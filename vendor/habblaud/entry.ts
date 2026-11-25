// API dos avatares para o Mini Office. Junta as peças da arte do Habblaud
// (MIT) que o editor precisa. Os grupos e rótulos vêm de
// client/src/ui/character-model.ts do Habblaud.
import type { PartKey } from './shared/appearance';
import { appearanceFromSeed } from './shared/world/appearance-flat';
import { editorConflict, editorOptions, fitToOptions } from './client/src/art/character/appearance';
import { CHAR_W, renderCharacter } from './client/src/art/character/render';
import type { PixelBuf } from './client/src/art/core/pixbuf';
import type { Appearance } from './client/src/art/api';

export { editorConflict, editorOptions, fitToOptions };

/** Um quadro do personagem em qualquer pose e direção (o mapa dos escritórios usa). */
export { renderCharacter };

export interface EditorRow {
  key: PartKey;
  label: string;
  kind: 'style' | 'color';
}

export const EDITOR_GROUPS: readonly { title: string; rows: readonly EditorRow[] }[] = [
  { title: 'Pele', rows: [{ key: 'skin', label: 'Tom', kind: 'color' }] },
  {
    title: 'Cabelo',
    rows: [
      { key: 'hairStyle', label: 'Estilo', kind: 'style' },
      { key: 'hair', label: 'Cor', kind: 'color' },
    ],
  },
  { title: 'Barba', rows: [{ key: 'facialHair', label: 'Estilo', kind: 'style' }] },
  { title: 'Olhos', rows: [{ key: 'eyes', label: 'Cor', kind: 'color' }] },
  {
    title: 'Parte de cima',
    rows: [
      { key: 'topStyle', label: 'Estilo', kind: 'style' },
      { key: 'top', label: 'Cor', kind: 'color' },
      { key: 'topAccent', label: 'Detalhe', kind: 'color' },
    ],
  },
  {
    title: 'Parte de baixo',
    rows: [
      { key: 'bottomStyle', label: 'Estilo', kind: 'style' },
      { key: 'bottom', label: 'Cor', kind: 'color' },
    ],
  },
  { title: 'Sapatos', rows: [{ key: 'shoes', label: 'Cor', kind: 'color' }] },
  {
    title: 'Acessório',
    rows: [
      { key: 'accessory', label: 'Tipo', kind: 'style' },
      { key: 'accessoryColor', label: 'Cor', kind: 'color' },
    ],
  },
];

const STYLE_LABELS: Partial<Record<PartKey, Readonly<Record<string, string>>>> = {
  hairStyle: {
    short: 'Curto', buzz: 'Raspado', spiky: 'Espetado', side_part: 'Repartido', curly: 'Cacheado', afro: 'Black power',
    bob: 'Chanel', long: 'Longo', ponytail: 'Rabo de cavalo', bun: 'Coque', pigtails: 'Maria-chiquinha', mohawk: 'Moicano',
    bald: 'Careca', wavy: 'Ondulado', saiyan: 'Saiyajin',
  },
  topStyle: {
    tshirt: 'Camiseta', hoodie: 'Moletom', shirt_tie: 'Camisa e gravata', sweater: 'Suéter', jacket: 'Jaqueta',
    blouse: 'Blusa', polo: 'Polo',
  },
  bottomStyle: { pants: 'Calça', shorts: 'Bermuda', skirt: 'Saia' },
  accessory: {
    none: 'Nenhum', glasses: 'Óculos', sunglasses: 'Óculos escuros', headphones: 'Fone', cap: 'Boné', beanie: 'Gorro',
    earrings: 'Brincos', bow: 'Laço',
  },
  facialHair: { none: 'Sem barba', stubble: 'Por fazer', beard: 'Barba', mustache: 'Bigode', goatee: 'Cavanhaque' },
};

export function styleLabel(key: PartKey, value: string): string {
  return STYLE_LABELS[key]?.[value] ?? value;
}

/** Sem acessório, não há cor de acessório para escolher. */
export function rowVisible(r: EditorRow, a: Pick<Appearance, 'accessory'>): boolean {
  return !(r.key === 'accessoryColor' && a.accessory === 'none');
}

/** Aparência sorteada (o "Sortear" do editor). */
export function randomAppearance(): Appearance {
  const seed = Math.floor(Math.random() * 0xffffffff);
  return { ...appearanceFromSeed(seed), lanyard: null };
}

/** Completa uma aparência salva (de versões antigas ou parcial) com valores válidos. */
export function normalizeAppearance(a: Partial<Appearance> | null | undefined): Appearance {
  if (!a || typeof a !== 'object') return randomAppearance();
  return fitToOptions({ ...randomAppearance(), ...a, lanyard: null } as Appearance);
}

function scaled(buf: PixelBuf, scale: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = buf.w * scale;
  c.height = buf.h * scale;
  const ctx = c.getContext('2d')!;
  const src = document.createElement('canvas');
  src.width = buf.w;
  src.height = buf.h;
  src.getContext('2d')!.putImageData(new ImageData(buf.data, buf.w, buf.h), 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function sprite(a: Appearance) {
  return renderCharacter({ appearance: a, dir: 'down', pose: 'stand', frame: 0 });
}

/** Corpo inteiro (prévia do editor). */
export function fullBodyCanvas(a: Appearance, scale = 4): HTMLCanvasElement {
  return scaled(sprite(a).buf, scale);
}

/** Busto: cabeça e ombros (20x20 a partir do topo do cabelo), como o avatar do Habblaud. */
export function bustCanvas(a: Appearance, scale = 2): HTMLCanvasElement {
  // O saiyajin começa 2 px mais alto que os outros penteados; o recorte sobe junto.
  const top = a.hairStyle === 'saiyan' ? 0 : 2;
  return scaled(sprite(a).buf.crop(2, top, CHAR_W - 4, 20), scale);
}
