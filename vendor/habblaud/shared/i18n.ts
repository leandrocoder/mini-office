// Mini Office: substitui o i18n do Habblaud. Os textos originais já são em
// português, então `tr` só preenche as lacunas {0}, {1}...
export function tr(src: string, args?: readonly unknown[]): string {
  if (!args || args.length === 0) return src;
  return src.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}
