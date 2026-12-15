import type { Affine } from '../core/scale';
import { compile, setPriceAffine, InstanceStore, TRANSFORM_GLSL, uniforms, type GL, type Paint } from './program';

/**
 * Instanced antialiased discs (liquidation bubbles, trade bubbles, markers).
 * Centre in data space, radius and stroke in device pixels, so markers keep
 * their size while the scales change. Per instance: x, y, radius, stroke
 * width, fill RGBA8, stroke RGBA8.
 */
const VERTEX = /* glsl */ `#version 300 es
precision highp float;
${TRANSFORM_GLSL}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_disc; // x, y, radius, stroke
layout(location = 2) in vec4 a_fill;
layout(location = 3) in vec4 a_stroke;
out vec2 v_local; out float v_radius; out float v_strokeWidth; out vec4 v_fill; out vec4 v_stroke;
void main() {
  vec2 centre = vec2(a_disc.x * u_x.x + u_x.y, priceY(a_disc.y));
  float extent = a_disc.z + 1.0;
  v_local = (a_corner * 2.0 - 1.0) * extent;
  v_radius = a_disc.z; v_strokeWidth = a_disc.w; v_fill = a_fill; v_stroke = a_stroke;
  gl_Position = vec4(toClip(centre + v_local), 0.0, 1.0);
}`;
const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_local; in float v_radius; in float v_strokeWidth; in vec4 v_fill; in vec4 v_stroke;
uniform float u_alpha;
out vec4 color;
void main() {
  float d = length(v_local);
  float outside = clamp(d - v_radius + 0.5, 0.0, 1.0);          // 1 beyond the edge
  float ring = v_strokeWidth > 0.0 ? clamp(d - (v_radius - v_strokeWidth) + 0.5, 0.0, 1.0) : 0.0;
  vec4 c = mix(v_fill, v_stroke, ring);
  float a = c.a * (1.0 - outside);
  if (a <= 0.0) discard;
  color = vec4(c.rgb * a, a) * u_alpha;
}`;

const STRIDE = 24;

export class CircleProgram {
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

export class CircleBatch {
  readonly store: InstanceStore;
  private readonly vao: WebGLVertexArrayObject;
  private bound = false;

  constructor(
    private readonly program: CircleProgram,
    capacity = 64,
  ) {
    this.store = new InstanceStore(program.gl, STRIDE, capacity);
    this.vao = program.gl.createVertexArray();
  }

  set count(n: number) {
    this.store.reserve(n);
    this.store.count = n;
  }

  set(
    i: number,
    x: number,
    y: number,
    radius: number,
    stroke: number,
    fill: readonly number[],
    strokeColor: readonly number[],
  ) {
    const f = this.store.f32;
    const o = i * 6;
    f[o] = x;
    f[o + 1] = y;
    f[o + 2] = radius;
    f[o + 3] = stroke;
    const u = this.store.u8;
    const b = i * STRIDE + 16;
    for (let k = 0; k < 4; k++) {
      u[b + k] = fill[k]!;
      u[b + 4 + k] = strokeColor[k]!;
    }
    this.store.markDirty(i, i);
  }

  draw(x: Affine, y: Affine, width: number, height: number) {
    const count = this.store.count;
    if (count <= 0) return;
    const gl = this.program.gl;
    this.store.upload();
    gl.bindVertexArray(this.vao);
    if (!this.bound) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.program.quad);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.store.buffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, 0);
      gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, STRIDE, 16);
      gl.vertexAttribDivisor(2, 1);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, STRIDE, 20);
      gl.vertexAttribDivisor(3, 1);
      this.bound = true;
    }
    gl.useProgram(this.program.program);
    gl.uniform2f(this.program.u.u_x, x.scale, x.offset);
    setPriceAffine(gl, this.program.u, y);
    gl.uniform2f(this.program.u.u_size, width, height);
    gl.uniform1f(this.program.u.u_alpha, this.program.paint.alpha);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  dispose() {
    this.store.dispose();
    this.program.gl.deleteVertexArray(this.vao);
  }
}
