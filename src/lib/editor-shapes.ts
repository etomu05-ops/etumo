export const EDITOR_SHAPES = ["rectangle", "ellipse", "line", "arrow"] as const;

export type EditorShape = (typeof EDITOR_SHAPES)[number];

export function isEditorShape(value: unknown): value is EditorShape {
  return EDITOR_SHAPES.some((shape) => shape === value);
}

export function getEditorShapeSvg(shape: EditorShape): string {
  const contents: Record<EditorShape, string> = {
    rectangle: '<rect x="28" y="28" width="584" height="344" rx="4" fill="#dbeafe" stroke="#1f2937" stroke-width="8"/>',
    ellipse: '<ellipse cx="320" cy="200" rx="260" ry="150" fill="#dcfce7" stroke="#1f2937" stroke-width="8"/>',
    line: '<line x1="40" y1="200" x2="600" y2="200" stroke="#1f2937" stroke-width="10" stroke-linecap="round"/>',
    arrow: '<line x1="40" y1="200" x2="560" y2="200" stroke="#1f2937" stroke-width="10" stroke-linecap="round"/><polygon points="540,130 620,200 540,270" fill="#1f2937"/>',
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">${contents[shape]}</svg>`;
}
