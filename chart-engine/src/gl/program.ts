import type { Affine } from '../core/scale';
export type GL = WebGL2RenderingContext;

export function compile(gl: GL, vertex: string, fragment: string): WebGLProgram {
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type);
    if (!s) throw new Error('bathy: cannot create shader');
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error('bathy: shader compile failed: ' + gl.getShaderInfoLog(s));
    return s;
  };
  const program = gl.createProgram();
  const vs = shader(gl.VERTEX_SHADER, vertex);
  const fs = shader(gl.FRAGMENT_SHADER, fragment);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error('bathy: program link failed: ' + gl.getProgramInfoLog(program));
  return program;
}

export function uniforms<K extends string>(
  gl: GL,
  program: WebGLProgram,
  names: readonly K[],
): Record<K, WebGLUniformLocation | null> {
  return Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(program, n)])) as Record<
    K,
    WebGLUniformLocation | null
  >;
}

/** Opacity of the layer being drawn; the chart sets it before each layer's draw (shaders multiply by it). */
export type Paint = { alpha: number };

/**
 * Shared GLSL: data-space value → pane-local device pixels → clip space.
 * u_x / u_y are the affines from TimeScale/PriceScale; u_size is the pane in
 * device pixels.
 */
export const TRANSFORM_GLSL = /* glsl */ `
uniform vec2 u_x;
uniform vec2 u_y;
uniform vec3 u_ylog; // x: 1 on a log scale; y: value origin; z: 1 / the scale's lower bound
uniform vec2 u_size;
float priceY(float v) {
  if (u_ylog.x > 0.5) return log(max((v + u_ylog.y) * u_ylog.z, 1e-30)) * u_y.x + u_y.y;
  return v * u_y.x + u_y.y;
}
vec2 toClip(vec2 px) { return vec2(px.x / u_size.x * 2.0 - 1.0, 1.0 - px.y / u_size.y * 2.0); }
`;

/** A grow-only instance buffer backed by one interleaved ArrayBuffer. */
export class InstanceStore {
  bytes: ArrayBuffer;
  f32: Float32Array;
  u8: Uint8Array;
  count = 0;
  /** Range of instances changed since the last upload. */
  private dirtyFrom = Infinity;
  private dirtyTo = -1;
  private gpuCapacity = 0;
  readonly buffer: WebGLBuffer;

  constructor(
    private readonly gl: GL,
    readonly stride: number,
    capacity = 256,
  ) {
    this.bytes = new ArrayBuffer(stride * capacity);
    this.f32 = new Float32Array(this.bytes);
    this.u8 = new Uint8Array(this.bytes);
    this.buffer = gl.createBuffer();
  }

  get capacity() {
    return this.bytes.byteLength / this.stride;
  }

  /** Ensure room for `n` instances, preserving existing content. */
  reserve(n: number) {
    if (n <= this.capacity) return;
    let next = this.capacity;
    while (next < n) next *= 2;
    const bytes = new ArrayBuffer(next * this.stride);
    new Uint8Array(bytes).set(this.u8);
    this.bytes = bytes;
    this.f32 = new Float32Array(bytes);
    this.u8 = new Uint8Array(bytes);
  }

  markDirty(from: number, to: number) {
    this.dirtyFrom = Math.min(this.dirtyFrom, from);
    this.dirtyTo = Math.max(this.dirtyTo, to);
  }

  /** Upload only what changed; reallocate the GPU buffer when it grew. */
  upload() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (this.gpuCapacity < this.capacity) {
      gl.bufferData(gl.ARRAY_BUFFER, this.bytes, gl.DYNAMIC_DRAW);
      this.gpuCapacity = this.capacity;
    } else if (this.dirtyTo >= this.dirtyFrom) {
      const from = Math.max(0, this.dirtyFrom);
      const to = Math.min(this.count, this.dirtyTo + 1);
      if (to > from)
        gl.bufferSubData(gl.ARRAY_BUFFER, from * this.stride, this.u8, from * this.stride, (to - from) * this.stride);
    }
    this.dirtyFrom = Infinity;
    this.dirtyTo = -1;
  }

  dispose() {
    this.gl.deleteBuffer(this.buffer);
  }
}

/** Upload a price affine (`u_y`, and `u_ylog` for a log scale). */
export function setPriceAffine(
  gl: GL,
  u: { u_y: WebGLUniformLocation | null; u_ylog: WebGLUniformLocation | null },
  y: Affine,
) {
  gl.uniform2f(u.u_y, y.scale, y.offset);
  gl.uniform3f(u.u_ylog, y.log ? 1 : 0, y.log?.origin ?? 0, y.log?.inv ?? 1);
}
