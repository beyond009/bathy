import type { RGBA } from '../core/color';
import type { Affine } from '../core/scale';
import { compile, setPriceAffine, InstanceStore, TRANSFORM_GLSL, uniforms, type GL, type Paint } from './program';

/**
 * Instanced line segments with a one-pixel antialiased edge. A polyline is a
 * run of segments; breaks (NaN values) simply emit no segment.
 */
const VERTEX = /* glsl */ `#version 300 es
precision highp float;
${TRANSFORM_GLSL}
uniform float u_width;
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_segment;
out float v_offset;
void main() {
  vec2 p0 = vec2(a_segment.x * u_x.x + u_x.y, priceY(a_segment.y));
  vec2 p1 = vec2(a_segment.z * u_x.x + u_x.y, priceY(a_segment.w));
  vec2 dir = p1 - p0; float len = length(dir);
  dir = len > 0.0 ? dir / len : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);
  float half_ = u_width * 0.5 + 1.0;
  float side = a_corner.y * 2.0 - 1.0;
  // Extend caps by half a width so consecutive segments overlap at joints.
  vec2 along = dir * (a_corner.x * 2.0 - 1.0) * u_width * 0.5;
  vec2 p = mix(p0, p1, a_corner.x) + along + normal * side * half_;
  v_offset = side * half_;
  gl_Position = vec4(toClip(p), 0.0, 1.0);
}`;
const FRAGMENT = /* glsl */ `#version 300 es
// highp: u_width is shared with the vertex stage and precisions must match.
precision highp float;
uniform vec4 u_color;
uniform float u_width;
uniform float u_alpha;
in float v_offset;
out vec4 color;
void main() {
  float a = u_color.a * clamp(u_width * 0.5 + 0.5 - abs(v_offset), 0.0, 1.0);
  color = vec4(u_color.rgb * a, a) * u_alpha;
}`;

const STRIDE = 16;

export class LineProgram {
  readonly program: WebGLProgram;
  readonly u: Record<
    'u_x' | 'u_y' | 'u_ylog' | 'u_size' | 'u_width' | 'u_color' | 'u_alpha',
    WebGLUniformLocation | null
  >;
  readonly quad: WebGLBuffer;
  constructor(
    readonly gl: GL,
    /** Opacity of the layer being drawn, shared by the chart's programs. */
    readonly paint: Paint = { alpha: 1 },
  ) {
    this.program = compile(gl, VERTEX, FRAGMENT);
    this.u = uniforms(gl, this.program, ['u_x', 'u_y', 'u_ylog', 'u_size', 'u_width', 'u_color', 'u_alpha'] as const);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  }
  dispose() {
    this.gl.deleteProgram(this.program);
    this.gl.deleteBuffer(this.quad);
  }
}

export class LineBatch {
  readonly store: InstanceStore;
  private readonly vao: WebGLVertexArrayObject;
  private boundFirst = -1;

  constructor(
    private readonly program: LineProgram,
    capacity = 256,
  ) {
    this.store = new InstanceStore(program.gl, STRIDE, capacity);
    this.vao = program.gl.createVertexArray();
  }

  /**
   * Replace all segments. `connect(i)` decides whether point i joins point
   * i - 1; non-finite coordinates never join.
   */
  setPolyline(xs: ArrayLike<number>, ys: ArrayLike<number>, connect: (i: number) => boolean = () => true): Int32Array {
    const length = xs.length;
    this.store.reserve(Math.max(1, length - 1));
    const f = this.store.f32;
    let n = 0;
    const source = new Int32Array(Math.max(0, length - 1));
    for (let i = 1; i < length; i++) {
      const x0 = xs[i - 1]!;
      const y0 = ys[i - 1]!;
      const x1 = xs[i]!;
      const y1 = ys[i]!;
      if (!(Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1)) || !connect(i))
        continue;
      const o = n * 4;
      f[o] = x0;
      f[o + 1] = y0;
      f[o + 2] = x1;
      f[o + 3] = y1;
      source[n] = i;
      n++;
    }
    this.store.count = n;
    this.store.markDirty(0, n - 1);
    /** For each segment, the index of its end point; lets layers draw only the visible slice. */
    return source.subarray(0, n);
  }

  draw(
    x: Affine,
    y: Affine,
    width: number,
    height: number,
    color: RGBA,
    lineWidth: number,
    first = 0,
    count = this.store.count - first,
  ) {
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
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, first * STRIDE);
      gl.vertexAttribDivisor(1, 1);
      this.boundFirst = first;
    }
    gl.useProgram(this.program.program);
    gl.uniform2f(this.program.u.u_x, x.scale, x.offset);
    setPriceAffine(gl, this.program.u, y);
    gl.uniform2f(this.program.u.u_size, width, height);
    gl.uniform1f(this.program.u.u_alpha, this.program.paint.alpha);
    gl.uniform1f(this.program.u.u_width, lineWidth);
    gl.uniform4f(this.program.u.u_color, color[0] / 255, color[1] / 255, color[2] / 255, color[3] / 255);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  dispose() {
    this.store.dispose();
    this.program.gl.deleteVertexArray(this.vao);
  }
}
