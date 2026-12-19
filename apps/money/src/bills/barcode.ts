import { writeBarcode } from "./zxing.ts";

/**
 * The PDF417 barcode of a HUB3 payment slip as SVG, for scanning with a banking app. Drawn from
 * the record exactly as read from the bill, in binary (UTF-8 bytes) with the HUB3 parameters:
 * error correction level 4, 9 data columns (HUB 3A, verzija 6, 2022).
 */
export async function hub3BarcodeSvg(hub3Raw: string): Promise<string> {
  const result = await writeBarcode(new TextEncoder().encode(hub3Raw), {
    format: "PDF417",
    options: "columns=9,ecLevel=4",
    withQuietZones: true,
  });
  if (result.error || !result.svg) throw new Error(result.error || "Barkod se ne može iscrtati.");
  return scalableSvg(result.svg);
}

/**
 * zxing's SVG has a fixed width and height and no viewBox, so CSS cannot scale it. Gives it a
 * viewBox (and crisp edges) instead, so it fills whatever box shows it.
 */
export function scalableSvg(svg: string): string {
  return svg.replace(/<svg\b([^>]*)>/, (_m, attrs: string) => {
    const w = /\bwidth="([\d.]+)"/.exec(attrs)?.[1];
    const h = /\bheight="([\d.]+)"/.exec(attrs)?.[1];
    let a = attrs.replace(/\s(width|height)="[^"]*"/g, "");
    if (w && h && !/\bviewBox=/.test(a)) a += ` viewBox="0 0 ${w} ${h}"`;
    if (!/shape-rendering=/.test(a)) a += ` shape-rendering="crispEdges"`;
    return `<svg${a} preserveAspectRatio="xMidYMid meet">`;
  });
}
