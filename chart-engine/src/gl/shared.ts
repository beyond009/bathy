import type { Renderer } from '../layers/layer';
import { AreaProgram } from './areas';
import { BandProgram } from './bands';
import { CircleProgram } from './circles';
import { HeatmapProgram } from './heatmap';
import { LineProgram } from './lines';
import type { Paint } from './program';
import { RectProgram } from './rects';

/** What a chart drawing through a {@link SharedContext} hears from it. */
type Member = { lost(): void; restored(): void };

/** Attributes every chart's WebGL2 context is created with. */
export const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  antialias: false,
  alpha: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
};

/**
 * One WebGL2 context for any number of charts. Browsers keep only about 16 contexts per page
 * and drop the oldest beyond that; charts given the same SharedContext (`new Chart(el, {
 * context })`) all draw through one, so a page can hold as many charts as it likes. Each chart
 * renders into a corner of this context's canvas and copies the result onto its own visible
 * canvas in the same task; programs are compiled once for all of them.
 *
 * Keep it for the page's lifetime ({@link page} gives one), or {@link dispose} it once its charts
 * are destroyed.
 */
export class SharedContext {
  private static pageContext: SharedContext | null = null;
  /** A context shared by every chart on the page that asks for it; created on first use. */
  static page(): SharedContext {
    if (!SharedContext.pageContext || SharedContext.pageContext.disposed)
      SharedContext.pageContext = new SharedContext();
    return SharedContext.pageContext;
  }

  /** @internal The offscreen canvas charts render into. */
  readonly canvas: HTMLCanvasElement;
  /** @internal */
  readonly gl: WebGL2RenderingContext;
  /** @internal Opacity of the layer being drawn, read by the shared programs. */
  readonly paint: Paint = { alpha: 1 };
  private programs: Renderer | null = null;
  private readonly members = new Set<Member>();
  private disposed = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = 1;
    const gl = this.canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
    if (!gl) throw new Error('bathy: WebGL2 is not available (enable hardware acceleration)');
    this.gl = gl;
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      for (const m of this.members) m.lost();
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.programs = null;
      for (const m of this.members) m.restored();
    });
  }

  /** Charts drawing through this context. */
  get charts(): number {
    return this.members.size;
  }

  /** @internal */
  attach(member: Member) {
    if (this.disposed) throw new Error('bathy: this SharedContext was disposed');
    this.members.add(member);
  }
  /** @internal */
  detach(member: Member) {
    this.members.delete(member);
  }

  /** @internal The programs, compiled on first use (again after a context loss). */
  renderer(): Renderer {
    this.programs ??= {
      gl: this.gl,
      rects: new RectProgram(this.gl, this.paint),
      lines: new LineProgram(this.gl, this.paint),
      heatmap: new HeatmapProgram(this.gl, this.paint),
      bands: new BandProgram(this.gl, this.paint),
      areas: new AreaProgram(this.gl, this.paint),
      circles: new CircleProgram(this.gl, this.paint),
    };
    return this.programs;
  }

  /**
   * @internal Make the canvas at least `width` × `height` device px. It only grows: resizing
   * reallocates the drawing buffer, and charts of different sizes take turns.
   */
  fit(width: number, height: number) {
    if (width > this.canvas.width) this.canvas.width = width;
    if (height > this.canvas.height) this.canvas.height = height;
  }

  /** Release the context. Charts still attached stop drawing; destroy them first. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.programs)
      for (const p of Object.values(this.programs)) if (p !== this.gl) (p as { dispose(): void }).dispose();
    this.programs = null;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.members.clear();
  }
}
