import type { RGBA } from '../core/color';
import type { Affine } from '../core/scale';
import { compile, setPriceAffine, InstanceStore, TRANSFORM_GLSL, uniforms, type GL, type Paint } from './program';

/**
 * Fill between a polyline and a horizontal base (area and baseline charts). One instanced quad per
 * segment spans the pane's full height; the fragment shader keeps what lies between the line and the
 * base, coloured by the side of the base it is on. The base is a uniform (CSS px from the top, as a
 * device-px y), so moving it never rebuilds geometry, and a line crossing the base splits exactly
 * where it crosses.
 */
const VERTEX = /* glsl */ `#version 300 es
precision highp float;
${TRANSFORM_GLSL}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_seg; // x0, value0, x1, value1
out float v_line; // the line's y at this x, device px from the top
out float v_y;
void main() {
  // Edges on whole device pixels: neighbouring quads then never share a partly covered pixel, where
  // multisampling would blend the translucent fill twice and leave a seam.
  float x = floor(mix(a_seg.x, a_seg.z, a_corner.x) * u_x.x + u_x.y + 0.5);
  v_line = mix(priceY(a_seg.y), priceY(a_seg.w), a_corner.x);
  v_y = a_corner.y * u_size.y;
  gl_Position = vec4(toClip(vec2(x, v_y)), 0.0, 1.0);
}`;
const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in float v_line;
in float v_y;
uniform vec2 u_size;
uniform float u_base;   // device px from the top
uniform vec4 u_above;   // colour above the base
uniform vec4 u_below;   // colour below it
uniform float u_fade;   // 0: solid; 1: fades to transparent at the base (from the pane's edge)
uniform float u_alpha;
out vec4 color;
void main() {
  if ((v_y - v_line) * (v_y - u_base) > 0.0) discard;
  vec4 c = v_y < u_base ? u_above : u_below;
  // A gradient over the pane, not per column: full colour at the pane's edge, clear at the base.
  float reach = v_y < u_base ? u_base : u_size.y - u_base;
  float t = reach > 0.5 ? clamp(abs(v_y - u_base) / reach, 0.0, 1.0) : 1.0;
  float a = c.a * (1.0 - u_fade * (1.0 - t));
  color = vec4(c.rgb * a, a) * u_alpha;
}`;

const STRIDE = 16;

export class AreaProgram {
  readonly program: WebGLProgram;
  readonly u: Record<
    'u_x' | 'u_y' | 'u_ylog' | 'u_size' | 'u_base' | 'u_above' | 'u_below' | 'u_fade' | 'u_alpha',
    WebGLUniformLocation | null
  >;
  readonly quad: WebGLBuffer;
  constructor(
    readonly gl: GL,
    /** Opacity of the layer being drawn, shared by the chart's programs. */
    readonly paint: Paint = { alpha: 1 },
  ) {
    this.program = compile(gl, VERTEX, FRAGMENT);
    this.u = uniforms(gl, this.program, [
      'u_x',
      'u_y',
      'u_ylog',
      'u_size',
      'u_base',
      'u_above',
      'u_below',
      'u_fade',
      'u_alpha',
    ] as const);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  }
  dispose() {
    this.gl.deleteProgram(this.program);
    this.gl.deleteBuffer(this.quad);
  }
}

/** Where the fill ends: the bottom of the pane, or a value on the price scale. */
export type AreaBase = { kind: 'bottom' } | { kind: 'value'; value: number };

export class AreaBatch {
  readonly store: InstanceStore;
  private readonly vao: WebGLVertexArrayObject;
  private boundFirst = -1;

  constructor(
    private readonly program: AreaProgram,
    capacity = 256,
  ) {
    this.store = new InstanceStore(program.gl, STRIDE, capacity);
    this.vao = program.gl.createVertexArray();
  }

  /** Segments between consecutive points; `connect(i)` decides whether i joins i - 1. Returns each segment's end index. */
  set(xs: ArrayLike<number>, values: ArrayLike<number>, connect: (i: number) => boolean): Int32Array {
    const n = xs.length;
    this.store.reserve(Math.max(1, n - 1));
    const f = this.store.f32;
    const source = new Int32Array(Math.max(0, n - 1));
    let k = 0;
    for (let i = 1; i < n; i++) {
      const x0 = xs[i - 1]!;
      const v0 = values[i - 1]!;
      const x1 = xs[i]!;
      const v1 = values[i]!;
      if (!(Number.isFinite(x0) && Number.isFinite(v0) && Number.isFinite(x1) && Number.isFinite(v1)) || !connect(i))
        continue;
      f[k * 4] = x0;
      f[k * 4 + 1] = v0;
      f[k * 4 + 2] = x1;
      f[k * 4 + 3] = v1;
      source[k] = i;
      k++;
    }
    this.store.count = k;
    this.store.markDirty(0, k - 1);
    return source.subarray(0, k);
  }

  /** `y` is the affine the points were written against (values relative to its origin). */
  draw(
    x: Affine,
    y: Affine,
    width: number,
    height: number,
    base: AreaBase,
    baseOrigin: number,
    above: RGBA,
    below: RGBA,
    fade: number,
    first = 0,
    count = this.store.count - first,
  ) {
    first = Math.max(0, first);
    count = Math.min(count, this.store.count - first);
    if (count <= 0) return;
    const gl = this.program.gl;
    const p = this.program;
    this.store.upload();
    gl.bindVertexArray(this.vao);
    if (this.boundFirst !== first) {
      gl.bindBuffer(gl.ARRAY_BUFFER, p.quad);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.store.buffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, first * STRIDE);
      gl.vertexAttribDivisor(1, 1);
      this.boundFirst = first;
    }
    gl.useProgram(p.program);
    gl.uniform2f(p.u.u_x, x.scale, x.offset);
    setPriceAffine(gl, p.u, y);
    gl.uniform2f(p.u.u_size, width, height);
    // The base's y in device px from the top, the way priceY places values (in doubles here).
    let baseY = height;
    if (base.kind === 'value') {
      const v = base.value - baseOrigin;
      baseY = y.log
        ? Math.log(Math.max((v + y.log.origin) * y.log.inv, 1e-30)) * y.scale + y.offset
        : v * y.scale + y.offset;
    }
    gl.uniform1f(p.u.u_base, baseY);
    gl.uniform4f(p.u.u_above, above[0] / 255, above[1] / 255, above[2] / 255, above[3] / 255);
    gl.uniform4f(p.u.u_below, below[0] / 255, below[1] / 255, below[2] / 255, below[3] / 255);
    gl.uniform1f(p.u.u_fade, fade);
    gl.uniform1f(p.u.u_alpha, p.paint.alpha);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  dispose() {
    this.store.dispose();
    this.program.gl.deleteVertexArray(this.vao);
  }
}
