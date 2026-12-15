/** Colours and font of everything the chart draws itself (background, grid, axes, crosshair, tags). */
export type Theme = {
  background: string;
  grid: string;
  /** Vertical grid lines at time ticks; off keeps the plot calm. */
  gridVertical: boolean;
  text: string;
  mutedText: string;
  axisLine: string;
  crosshair: string;
  crosshairLabel: string;
  crosshairLabelText: string;
  paneSeparator: string;
  /** Live price tag, pulse and follow cues. */
  accent: string;
  accentText: string;
  /** Visible-range high / low annotations. */
  annotation: string;
  annotationText: string;
  fontFamily: string;
  fontSize: number;
};

const FONT = '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif';

/** Default dark theme: blue-slate panels, amber accent. */
export const DARK_THEME: Theme = {
  background: '#0f1419',
  grid: 'rgba(139,152,165,0.055)',
  gridVertical: false,
  text: '#e6edf3',
  mutedText: '#8b98a5',
  axisLine: '#222b35',
  crosshair: 'rgba(230,237,243,0.3)',
  crosshairLabel: '#26303b',
  crosshairLabelText: '#e6edf3',
  paneSeparator: '#222b35',
  accent: '#f2a93b',
  accentText: '#0f1419',
  annotation: '#e6edf3',
  annotationText: '#0f1419',
  fontFamily: FONT,
  fontSize: 11,
};

/** Light counterpart of {@link DARK_THEME}. */
export const LIGHT_THEME: Theme = {
  background: '#fbfbfa',
  grid: 'rgba(15,23,42,0.06)',
  gridVertical: false,
  text: '#1b2129',
  mutedText: '#6b7280',
  axisLine: '#e3e5e8',
  crosshair: 'rgba(27,33,41,0.3)',
  crosshairLabel: '#1b2129',
  crosshairLabelText: '#fbfbfa',
  paneSeparator: '#e3e5e8',
  accent: '#b97a12',
  accentText: '#ffffff',
  annotation: '#1b2129',
  annotationText: '#fbfbfa',
  fontFamily: FONT,
  fontSize: 11,
};
