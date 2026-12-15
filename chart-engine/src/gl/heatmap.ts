import type { RGBA } from '../core/color';
import type { Affine } from '../core/scale';
import { compile, setPriceAffine, TRANSFORM_GLSL, uniforms, type GL, type Paint } from './program';

/**
 * A time × price grid stored as an R32F texture (columns = time buckets,
 * rows = price buckets) and coloured by a 256-entry palette in the fragment
 * shader. The grid is one quad (one per tile past `MAX_TEXTURE_SIZE`), so cost is
 * per screen pixel, not per cell: a 4K book heatmap draws as cheaply as a small one.
 */
const VERTEX = /* glsl */ `#version 300 es
precision highp float;
${TRANSFORM_GLSL}
uniform vec4 u_extent; // the whole grid: x0, x1, y0, y1 in data space
uniform vec2 u_quad;   // this quad's left and right edges as fractions of the grid's width
layout(location = 0) in vec2 a_corner;
void main() {
  float fx = mix(u_quad.x, u_quad.y, a_corner.x);
  vec2 data = vec2(mix(u_extent.x, u_extent.y, fx), mix(u_extent.z, u_extent.w, a_corner.y));
  gl_Position = vec4(toClip(vec2(data.x * u_x.x + u_x.y, priceY(data.y))), 0.0, 1.0);
}`;
const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 u_size;
uniform sampler2D u_grid;
uniform sampler2D u_palette;
uniform float u_scale;  // 1 / value that maps to the top of the palette
uniform float u_gamma;
uniform float u_opacity;
uniform int u_smooth;   // 1 = blend between neighbouring price rows, time stays sharp
// On a log scale the quad's height is spread by log(price): x = 1, y / z = the grid's bottom
// and top prices. Map the screen fraction back to a price fraction so rows land where they belong.
uniform vec3 u_rows;
// A grid larger than the texture size is split into tiles (see gridTiles). Each tile's quad
// reaches a little past its own cells so that no seam falls on a quad edge (multisampling would
// blend the neighbours there); cells of other tiles are discarded by their grid index instead.
uniform vec4 u_tile;   // first column, columns, first row, rows held by this texture
uniform vec2 u_cells;  // columns and rows of the whole grid
uniform int u_ring;    // texture column of the grid's first (oldest) column: a ring of columns (appendColumn)
// The cell under a pixel comes from the pixel's own position, never from values interpolated
// across a quad, so it is the same however the grid is split.
uniform vec2 u_origin; // the viewport's lower-left corner, window px
uniform vec4 u_span;   // the grid's left edge and its columns per px; its bottom edge and 1 / its height in px
out vec4 color;
void main() {
  vec2 at = gl_FragCoord.xy - u_origin;
  vec2 uv = vec2((at.x - u_span.x) * u_span.y / u_cells.x, ((u_size.y - at.y) - u_span.z) * u_span.w);
  if (u_rows.x > 0.5) uv.y = (exp(mix(log(u_rows.y), log(u_rows.z), uv.y)) - u_rows.y) / (u_rows.z - u_rows.y);
  // Texture width runs along price, height along time (see setGrid).
  ivec4 tile = ivec4(u_tile);
  ivec2 cells = ivec2(u_cells);
  int column = (clamp(int(floor((at.x - u_span.x) * u_span.y)), 0, cells.x - 1) + u_ring) % cells.x;
  if (column < tile.x || column >= tile.x + tile.y) discard;
  column -= tile.x;
  // The cell is picked by index, not by texture(): the same rounding in one texture or in many.
  int row = clamp(int(floor(uv.y * u_cells.y)), 0, cells.y - 1);
  if (row < tile.z || row >= tile.z + tile.w) discard;
  float value;
  if (u_smooth == 1) {
    float y = uv.y * u_cells.y - 0.5;
    int below = int(floor(y)); float f = y - float(below);
    int last = tile.z + tile.w - 1;
    float a = texelFetch(u_grid, ivec2(clamp(below, tile.z, last) - tile.z, column), 0).r;
    float b = texelFetch(u_grid, ivec2(clamp(below + 1, tile.z, last) - tile.z, column), 0).r;
    value = mix(a, b, smoothstep(0.0, 1.0, f));
  } else {
    value = texelFetch(u_grid, ivec2(row - tile.z, column), 0).r;
  }
  if (!(value > 0.0)) discard;
  float t = pow(clamp(value * u_scale, 0.0, 1.0), u_gamma);
  vec4 c = texture(u_palette, vec2(t, 0.5));
  float a = c.a * u_opacity;
  color = vec4(c.rgb * a, a);
}`;

export class HeatmapProgram {
  readonly program: WebGLProgram;
  readonly u: Record<
    | 'u_x'
    | 'u_y'
    | 'u_ylog'
    | 'u_rows'
    | 'u_size'
    | 'u_extent'
    | 'u_quad'
    | 'u_tile'
    | 'u_cells'
    | 'u_ring'
    | 'u_origin'
    | 'u_span'
    | 'u_grid'
    | 'u_palette'
    | 'u_scale'
    | 'u_gamma'
    | 'u_opacity'
    | 'u_smooth',
    WebGLUniformLocation | null
  >;
  readonly quad: WebGLBuffer;
  readonly vao: WebGLVertexArrayObject;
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
      'u_rows',
      'u_size',
      'u_extent',
      'u_quad',
      'u_tile',
      'u_cells',
      'u_ring',
      'u_origin',
      'u_span',
      'u_grid',
      'u_palette',
      'u_scale',
      'u_gamma',
      'u_opacity',
      'u_smooth',
    ] as const);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }
  dispose() {
    this.gl.deleteProgram(this.program);
    this.gl.deleteBuffer(this.quad);
    this.gl.deleteVertexArray(this.vao);
  }
}

export type GridExtent = { x0: number; x1: number; y0: number; y1: number };

/** One texture's share of a grid: columns [column, column + columns), rows [row, row + rows). */
export type GridTile = { column: number; columns: number; row: number; rows: number };

/**
 * Split a grid into tiles no side of which exceeds `max` texels, as evenly as possible
 * (so no tile is a sliver). One tile when the grid fits.
 */
export function gridTiles(columns: number, rows: number, max: number): GridTile[] {
  const split = (n: number) => {
    const count = Math.max(1, Math.ceil(n / max));
    const size = Math.ceil(n / count);
    const out: [number, number][] = [];
    for (let at = 0; at < n; at += size) out.push([at, Math.min(size, n - at)]);
    return out;
  };
  const tiles: GridTile[] = [];
  for (const [column, cs] of split(columns))
    for (const [row, rs] of split(rows)) tiles.push({ column, columns: cs, row, rows: rs });
  return tiles;
}

export class HeatmapTexture {
  /** One texture per tile; a grid larger than `MAX_TEXTURE_SIZE` on either side takes several. */
  private tiles: (GridTile & { texture: WebGLTexture })[] = [];
  private palette: WebGLTexture;
  columns = 0;
  rows = 0;
  /** @internal Largest texture side to use; tests lower it to exercise tiling. */
  maxSize: number;

  constructor(private readonly program: HeatmapProgram) {
    const gl = program.gl;
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.palette = this.texture();
  }

  private texture() {
    const gl = this.program.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /**
   * Upload part of a column-major grid straight from `values`: texture rows are grid columns,
   * so `UNPACK_ROW_LENGTH` = grid rows and the skips pick the tile without copying.
   */
  private upload(tile: GridTile, values: Float32Array, column: number, columns: number, whole: boolean) {
    const gl = this.program.gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, this.rows);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, tile.row);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, whole ? column : 0);
    if (whole) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, tile.rows, columns, 0, gl.RED, gl.FLOAT, values);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, column - tile.column, tile.rows, columns, gl.RED, gl.FLOAT, values);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  }

  /** Column-major values: `values[column * rows + row]`, row 0 = lowest price. */
  setGrid(values: Float32Array, columns: number, rows: number) {
    const gl = this.program.gl;
    this.columns = columns;
    this.rows = rows;
    // Texture rows are time columns here (width = rows, height = columns) so a
    // column of the grid is one contiguous texture row and live updates are a
    // single texSubImage2D call per tile.
    const layout = columns && rows ? gridTiles(columns, rows, this.maxSize) : [];
    for (const old of this.tiles.slice(layout.length)) gl.deleteTexture(old.texture);
    this.tiles = layout.map((tile, i) => ({ ...tile, texture: this.tiles[i]?.texture ?? this.texture() }));
    for (const tile of this.tiles) {
      gl.bindTexture(gl.TEXTURE_2D, tile.texture);
      this.upload(tile, values, tile.column, tile.columns, true);
    }
  }

  /** Overwrite one time column (live update of the newest snapshot). */
  setColumn(column: number, values: Float32Array) {
    const gl = this.program.gl;
    for (const tile of this.tiles) {
      if (column < tile.column || column >= tile.column + tile.columns) continue;
      gl.bindTexture(gl.TEXTURE_2D, tile.texture);
      this.upload(tile, values, column, 1, false);
    }
  }

  /** Palette stops are sampled into a 256×1 RGBA8 texture with linear blending. */
  setPalette(stops: readonly { at: number; color: RGBA }[]) {
    const data = new Uint8Array(256 * 4);
    const sorted = [...stops].sort((a, b) => a.at - b.at);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let j = 0;
      while (j < sorted.length - 2 && sorted[j + 1]!.at < t) j++;
      const a = sorted[j]!;
      const b = sorted[Math.min(j + 1, sorted.length - 1)]!;
      const f = b.at > a.at ? Math.max(0, Math.min(1, (t - a.at) / (b.at - a.at))) : 0;
      for (let k = 0; k < 4; k++) data[i * 4 + k] = Math.round(a.color[k]! + (b.color[k]! - a.color[k]!) * f);
    }
    const gl = this.program.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.palette);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  /** `ring`: texture column holding the grid's first column (columns wrap around, see appendColumn). */
  draw(
    x: Affine,
    y: Affine,
    width: number,
    height: number,
    extent: GridExtent,
    maxValue: number,
    gamma: number,
    opacity: number,
    smooth = false,
    ring = 0,
  ) {
    if (!this.columns || !this.rows) return;
    const gl = this.program.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.bindVertexArray(p.vao);
    gl.uniform2f(p.u.u_x, x.scale, x.offset);
    setPriceAffine(gl, p.u, y);
    gl.uniform2f(p.u.u_size, width, height);
    gl.uniform1f(p.u.u_scale, maxValue > 0 ? 1 / maxValue : 0);
    gl.uniform1f(p.u.u_gamma, gamma);
    gl.uniform1f(p.u.u_opacity, opacity * p.paint.alpha);
    gl.uniform1i(p.u.u_smooth, smooth ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.palette);
    gl.uniform1i(p.u.u_palette, 1);
    gl.uniform1i(p.u.u_grid, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform4f(p.u.u_extent, extent.x0, extent.x1, extent.y0, extent.y1);
    const o = y.log?.origin ?? 0;
    const logRows = !!y.log && extent.y0 + o > 0 && extent.y1 > extent.y0;
    gl.uniform3f(p.u.u_rows, logRows ? 1 : 0, extent.y0 + o, extent.y1 + o);
    gl.uniform2f(p.u.u_cells, this.columns, this.rows);
    gl.uniform1i(p.u.u_ring, ring);
    const view = gl.getParameter(gl.VIEWPORT) as Int32Array;
    gl.uniform2f(p.u.u_origin, view[0]!, view[1]!);
    // The grid's edges in viewport px (y from the top), in doubles, as the vertex shader places them.
    const toY = (v: number) =>
      y.log ? Math.log(Math.max((v + y.log.origin) * y.log.inv, 1e-30)) * y.scale + y.offset : v * y.scale + y.offset;
    const left = extent.x0 * x.scale + x.offset;
    const right = extent.x1 * x.scale + x.offset;
    const bottom = toY(extent.y0);
    gl.uniform4f(p.u.u_span, left, this.columns / (right - left), bottom, 1 / (toY(extent.y1) - bottom));
    // Two device pixels as a fraction of the grid's width: how far a tile's quad reaches past its
    // inner edges. Tiles of rows span the grid's full height (more than 16 384 price rows is rare).
    // With a ring offset a tile's texture columns can show in two places: its quad spans the grid.
    const reach = ring && this.tiles.length > 1 ? 1 : 2 / Math.abs(x.scale * (extent.x1 - extent.x0)) || 1;
    for (const tile of this.tiles) {
      const end = tile.column + tile.columns;
      const left = tile.column === 0 ? 0 : Math.max(0, tile.column / this.columns - reach);
      const right = end === this.columns ? 1 : Math.min(1, end / this.columns + reach);
      gl.uniform2f(p.u.u_quad, left, right);
      gl.uniform4f(p.u.u_tile, tile.column, tile.columns, tile.row, tile.rows);
      gl.bindTexture(gl.TEXTURE_2D, tile.texture);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.bindVertexArray(null);
  }

  dispose() {
    const gl = this.program.gl;
    for (const tile of this.tiles) gl.deleteTexture(tile.texture);
    this.tiles = [];
    gl.deleteTexture(this.palette);
  }
}
