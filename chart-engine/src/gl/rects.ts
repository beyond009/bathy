import type { RGBA } from '../core/color';
import type { Affine } from '../core/scale';
import { compile, setPriceAffine, InstanceStore, TRANSFORM_GLSL, uniforms, type GL, type Paint } from './program';

/**
 * One instanced program for every axis-aligned rectangle: candle bodies and
 * wicks, volume bars, footprint and profile cells, grid lines.
 *
 * Per instance: x0, x1, y0, y1 in data space; minW, minH in device pixels;
 * RGBA8 colour. A negative minW means "exactly |minW| px wide, centred"
 * (wicks, grid lines); positive values are lower bounds so thin bars stay
 * visible when zoomed out. Edges are snapped to whole device pixels.
 */
const VERTEX = /* glsl */ `#version 300 es
precision highp float;
${TRANSFORM_GLSL}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_rect;
layout(location = 2) in vec2 a_min;
layout(location = 3) in vec4 a_color;
out vec4 v_color;
vec2 span(float a, float b, float minimum) {
  float lo = min(a, b); float hi = max(a, b); float c = (lo + hi) * 0.5;
  if (minimum < 0.0) { lo = c + minimum * 0.5; hi = c - minimum * 0.5; }
  else if (hi - lo < minimum) { lo = c - minimum * 0.5; hi = c + minimum * 0.5; }
  lo = floor(lo + 0.5); hi = max(floor(hi + 0.5), lo + 1.0);
  return vec2(lo, hi);
}
void main() {
  vec2 x = span(a_rect.x * u_x.x + u_x.y, a_rect.y * u_x.x + u_x.y, a_min.x);
  vec2 y = span(priceY(a_rect.z), priceY(a_rect.w), a_min.y);
  gl_Position = vec4(toClip(vec2(mix(x.x, x.y, a_corner.x), mix(y.x, y.y, a_corner.y))), 0.0, 1.0);
  v_color = a_color;
}`;
const FRAGMENT = /* glsl */ `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 color;
uniform float u_alpha;
void main() { color = vec4(v_color.rgb * v_color.a, v_color.a) * u_alpha; }`;

const STRIDE = 28; // 6 × f32 + 4 × u8

export class RectProgram {
  readonly program: WebGLProgram;
  readonly u: Record<'u_x' | 'u_y' | 'u_ylog' | 'u_size' | 'u_alpha', WebGLUniformLocation | null>;
  readonly quad: WebGLBuffer;

  constructor(
    readonly gl: GL,
    /** Opacity of the layer being drawn, shared by the chart's programs. */
    readonly paint: Paint = { alpha: 1 },
  ) {
    this.program = compile(gl, VERTEX, FRAGMENT);
    this.u = uniforms(gl, this.program, ['u_x', 'u_y', 'u_ylog', 'u_size', 'u_alpha'] as const);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  }

  dispose() {
    this.gl.deleteProgram(this.program);
    this.gl.deleteBuffer(this.quad);
  }
}

export class RectBatch {
  readonly store: InstanceStore;
  private readonly vao: WebGLVertexArrayObject;
  private boundFirst = -1;

  constructor(
    private readonly program: RectProgram,
    capacity = 256,
  ) {
    const gl = program.gl;
    this.store = new InstanceStore(gl, STRIDE, capacity);
    this.vao = gl.createVertexArray();
  }

  get count() {
    return this.store.count;
  }
  set count(n: number) {
    this.store.reserve(n);
    this.store.count = n;
  }

  /** Write instance `i`; call `count = …` first when appending. */
  set(i: number, x0: number, x1: number, y0: number, y1: number, minW: number, minH: number, color: RGBA) {
    const f = this.store.f32;
    const o = i * 7;
    f[o] = x0;
    f[o + 1] = x1;
    f[o + 2] = y0;
    f[o + 3] = y1;
    f[o + 4] = minW;
    f[o + 5] = minH;
    const u = this.store.u8;
    const b = i * STRIDE + 24;
    u[b] = color[0];
    u[b + 1] = color[1];
    u[b + 2] = color[2];
    u[b + 3] = color[3];
    this.store.markDirty(i, i);
  }

  /**
   * Draw instances [first, first + count). Layers pass the visible slice of
   * time-sorted data so off-screen history costs nothing.
   */
  draw(x: Affine, y: Affine, width: number, height: number, first = 0, count = this.store.count - first) {
    first = Math.max(0, first);
    count = Math.min(count, this.store.count - first);
    if (count <= 0) return;
    const gl = this.program.gl;
    this.store.upload();
    gl.bindVertexArray(this.vao);
    if (this.boundFirst !== first) this.bind(first);
    gl.useProgram(this.program.program);
    gl.uniform2f(this.program.u.u_x, x.scale, x.offset);
    setPriceAffine(gl, this.program.u, y);
    gl.uniform2f(this.program.u.u_size, width, height);
    gl.uniform1f(this.program.u.u_alpha, this.program.paint.alpha);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  /**
   * WebGL2 has no base-instance draw, so the first visible instance is
   * selected by offsetting the attribute pointers. Reallocating the buffer
   * keeps the binding, so this only reruns when the slice start moves.
   */
  private bind(first: number) {
    const gl = this.program.gl;
    const base = first * STRIDE;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.program.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.store.buffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, base);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, STRIDE, base + 16);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, STRIDE, base + 24);
    gl.vertexAttribDivisor(3, 1);
    this.boundFirst = first;
  }

  dispose() {
    this.store.dispose();
    this.program.gl.deleteVertexArray(this.vao);
  }
}
