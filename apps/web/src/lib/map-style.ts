import { layers, namedFlavor } from "@protomaps/basemaps";
import type { StyleSpecification } from "maplibre-gl";

export type MapFlavor = "light" | "dark";

/** Style, glyphs, and sprites are same-origin absolute URLs. Nothing here is a CDN URL. */
export function offlineBasemapStyle(tileUrl: string, origin: string, flavor: MapFlavor = "dark"): StyleSpecification {
  const root = origin.replace(/\/$/, "");
  return {
    version: 8,
    glyphs: `${root}/map-assets/fonts/{fontstack}/{range}.pbf`,
    sprite: `${root}/map-assets/sprites/v4/${flavor}`,
    sources: {
      protomaps: {
        type: "vector",
        url: tileUrl,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
    },
    layers: layers("protomaps", namedFlavor(flavor), { lang: "en" }),
  };
}

export function pmtilesSourceUrl(origin: string, id: string): string {
  return `pmtiles://${origin}/api/maps/tiles?id=${encodeURIComponent(id)}`;
}
