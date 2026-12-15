import type { RGBA } from '../core/color';
import type { Affine } from '../core/scale';
import { compile, setPriceAffine, InstanceStore, TRANSFORM_GLSL, uniforms, type GL, type Paint } from './program';

/**
 * Filled area between two polylines (VWAP bands, Bollinger, value areas over
 * time). One instanced trapezoid per segment: x0, x1, then bottom and top at
 * both ends.
 */
const VERTEX = /* glsl */ `#version 300 es
precision highp float;
${TRANSFORM_GLSL}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_x;
layout(location = 2) in vec4 a_y; // bottom0, bottom1, top0, top1
void main() {
  float x = mix(a_x.x, a_x.y, a_corner.x);
  float bottom = mix(a_y.x, a_y.y, a_corner.x); float top = mix(a_y.z, a_y.w, a_corner.x);
  float y = mix(bottom, top, a_corner.y);
  gl_Position = vec4(toClip(vec2(x * u_x.x + u_x.y, priceY(y))), 0.0, 1.0);
}`;
const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 u_color;
out vec4 color;
uniform float u_alpha;
void main() { color = vec4(u_color.rgb * u_color.a, u_color.a) * u_alpha; }`;

const STRIDE = 24;

export class BandProgram {
  readonly program: WebGLProgram;
  readonly u: Record<'u_x' | 'u_y' | 'u_ylog' | 'u_size' | 'u_color' | 'u_alpha', WebGLUniformLocation | null>;
  readonly quad: WebGLBuffer;
  constructor(
    readonly gl: GL,
    /** Opacity of the layer being drawn, shared by the chart's programs. */
    readonly paint: Paint = { alpha: 1 },
  ) {
    this.program = compile(gl, VERTEX, FRAGMENT);
    this.u = uniforms(gl, this.program, ['u_x', 'u_y', 'u_ylog', 'u_size', 'u_color', 'u_alpha'] as const);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  }
  dispose() {
    this.gl.deleteProgram(this.program);
    this.gl.deleteBuffer(this.quad);
  }
}

export class BandBatch {
  readonly store: InstanceStore;
  private readonly vao: WebGLVertexArrayObject;
  private boundFirst = -1;

  constructor(
    private readonly program: BandProgram,
    capacity = 256,
  ) {
    this.store = new InstanceStore(program.gl, STRIDE, capacity);
    this.vao = program.gl.createVertexArray();
  }

  /** Segments between consecutive points; `connect(i)` decides whether i joins i - 1. Returns each segment's end index. */
  set(
    xs: ArrayLike<number>,
    lower: ArrayLike<number>,
    upper: ArrayLike<number>,
    connect: (i: number) => boolean,
  ): Int32Array {
    const n = xs.length;
    this.store.reserve(Math.max(1, n - 1));
    const f = this.store.f32;
    const source = new Int32Array(Math.max(0, n - 1));
    let k = 0;
    for (let i = 1; i < n; i++) {
      const values = [xs[i - 1]!, xs[i]!, lower[i - 1]!, lower[i]!, upper[i - 1]!, upper[i]!];
      if (!values.every(Number.isFinite) || !connect(i)) continue;
      f.set(values, k * 6);
      source[k] = i;
      k++;
    }
    this.store.count = k;
    this.store.markDirty(0, k - 1);
    return source.subarray(0, k);
  }

  draw(x: Affine, y: Affine, width: number, height: number, color: RGBA, first = 0, count = this.store.count - first) {
    first = Math.max(0, first);
    count = Math.min(count, this.store.count - first);
    if (count <= 0) return;
    const gl = this.program.gl;
    this.store.upload();
    gl.bindVertexArray(this.vao);
    if (this.boundFirst !== first) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.program.quad);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.store.buffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, first * STRIDE);
      gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, STRIDE, first * STRIDE + 8);
      gl.vertexAttribDivisor(2, 1);
      this.boundFirst = first;
    }
    gl.useProgram(this.program.program);
    gl.uniform2f(this.program.u.u_x, x.scale, x.offset);
    setPriceAffine(gl, this.program.u, y);
    gl.uniform2f(this.program.u.u_size, width, height);
    gl.uniform1f(this.program.u.u_alpha, this.program.paint.alpha);
    gl.uniform4f(this.program.u.u_color, color[0] / 255, color[1] / 255, color[2] / 255, color[3] / 255);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  dispose() {
    this.store.dispose();
    this.program.gl.deleteVertexArray(this.vao);
  }
}
