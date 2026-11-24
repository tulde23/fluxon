import maplibregl, { type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl';
import { useEffect, useRef } from 'react';

import 'maplibre-gl/dist/maplibre-gl.css';

import type { Coords } from '../api.ts';

/**
 * The same tiles as the app and the admin portal's simulator: OpenFreeMap's Liberty
 * style, keyless, so the three show the same streets. Allowed by the window's
 * Content-Security-Policy (`connect-src`), with `worker-src blob:` for MapLibre.
 */
const MapStyle = 'https://tiles.openfreemap.org/styles/liberty';

/** Where the map opens with nothing chosen yet: the whole of the continental US. */
const Overview = { center: [-98.35, 39.5] as [number, number], zoom: 3 };

const lngLat = (point: Coords): [number, number] => [point.longitude, point.latitude];

interface TripMapProps {
  readonly from: Coords | null;
  readonly to: Coords | null;
  readonly device: Coords | null;
  readonly legs: readonly (readonly Coords[])[];
  readonly onPick: (at: Coords) => void;
}

/**
 * The Location tab's map: the start, the destination, the planned roads and where the
 * device is now. A click picks a point, which the tab decides the meaning of. Drawing
 * only: what the trip does is `trip.ts`.
 */
export function TripMap({ from, to, device, legs, onPick }: TripMapProps) {
  const holder = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const ready = useRef(false);
  const pick = useRef(onPick);
  const latest = useRef({ from, to, device, legs });

  pick.current = onPick;
  latest.current = { from, to, device, legs };

  const draw = () => {
    const instance = map.current;

    if (!instance || !ready.current) {
      return;
    }

    const now = latest.current;

    (instance.getSource('legs') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: now.legs.map((leg, index) => ({
        type: 'Feature',
        properties: { back: index > 0 },
        geometry: { type: 'LineString', coordinates: leg.map(lngLat) },
      })),
    });

    const marks = [
      now.from && { kind: 'from', at: now.from },
      now.to && { kind: 'to', at: now.to },
      now.device && { kind: 'device', at: now.device },
    ].filter((mark): mark is { kind: string; at: Coords } => Boolean(mark));

    (instance.getSource('marks') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: marks.map((mark) => ({
        type: 'Feature',
        properties: { kind: mark.kind },
        geometry: { type: 'Point', coordinates: lngLat(mark.at) },
      })),
    });
  };

  useEffect(() => {
    if (!holder.current) {
      return;
    }

    const start = latest.current.from ?? latest.current.device;
    const instance = new maplibregl.Map({
      container: holder.current,
      style: MapStyle,
      ...(start ? { center: lngLat(start), zoom: 13 } : Overview),
      attributionControl: { compact: true },
    });

    map.current = instance;
    instance.getCanvas().style.cursor = 'crosshair';
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    instance.on('click', (event) => pick.current({ latitude: event.lngLat.lat, longitude: event.lngLat.lng }));
    instance.on('load', () => {
      instance.addSource('legs', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      instance.addSource('marks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      instance.addLayer({
        id: 'legs',
        type: 'line',
        source: 'legs',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          // Not the window's tokens: these draw on a light map, where --primary's cyan is too pale.
          'line-color': ['case', ['get', 'back'], '#8db0bb', '#0a9cc0'],
          'line-width': 4,
          'line-opacity': 0.85,
        },
      });
      instance.addLayer({
        id: 'marks',
        type: 'circle',
        source: 'marks',
        paint: {
          'circle-radius': ['match', ['get', 'kind'], 'device', 8, 6],
          'circle-color': ['match', ['get', 'kind'], 'from', '#2fbf71', 'to', '#ef4d4d', '#ff7a5c'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      });
      ready.current = true;
      draw();
    });

    // The panel resizes with its drag handle; the canvas must follow it.
    const resize = new ResizeObserver(() => instance.resize());

    resize.observe(holder.current);

    return () => {
      resize.disconnect();
      ready.current = false;
      map.current = null;
      instance.remove();
    };
  }, []);

  useEffect(draw, [from, to, device, legs]);

  // A new plan is framed whole, start to destination and back.
  useEffect(() => {
    const instance = map.current;
    const points = legs.flat();

    if (!instance || points.length < 2) {
      return;
    }

    const bounds = new maplibregl.LngLatBounds(lngLat(points[0]!), lngLat(points[0]!));

    points.forEach((point) => bounds.extend(lngLat(point)));
    instance.fitBounds(bounds, { padding: 48, maxZoom: 16, duration: 400 });
  }, [legs]);

  return <div className="trip-map" ref={holder} />;
}
