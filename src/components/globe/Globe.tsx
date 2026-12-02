'use client';

import { useEffect, useRef, useState } from 'react';
import { Compass, Minus, Moon, Plus, Sun } from 'lucide-react';
import type { Earth, ScreenPoint } from './earth';
import { projectHome } from './view';
import type { Place } from '@/content/places';
import type { Lang } from '@/content/profile';

interface GlobeProps {
  lang: Lang;
  places: Place[];
  selected: string | null;
  onSelect: (id: string) => void;
  // Called by the reset control while a place is open; says whether it was worked from the keyboard.
  onClose: (viaKeyboard: boolean) => void;
  labels: { zoomIn: string; zoomOut: string; reset: string; day: string; night: string; canvas: string };
}

type Status = 'loading' | 'ready' | 'fallback';

const NIGHT_KEY = 'earth-view';

// With reduced motion the globe cuts to its new view instead of flying there; a short fade softens the cut.
function softenCut(...layers: (HTMLElement | null)[]) {
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  layers.forEach((el) => el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease' }));
}

// The WebGL globe. three.js is loaded on demand, so the page renders (and works) before it arrives;
// until then, or without WebGL, the stage shows a still image of the globe.
export default function Globe({ lang, places, selected, onSelect, onClose, labels }: GlobeProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markersRef = useRef<HTMLDivElement>(null);
  const markerRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const earthRef = useRef<Earth | null>(null);
  const selectedRef = useRef(selected);
  const resetRef = useRef(false);
  const [status, setStatus] = useState<Status>('loading');
  const [night, setNight] = useState(false);
  const nightRef = useRef(night);
  // The pins pulse now and then to say they can be opened; once one has been, they have said it.
  const [explored, setExplored] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(NIGHT_KEY) === 'night') setNight(true);
    } catch {
      // Storage unavailable: start on the day side.
    }
  }, []);

  useEffect(() => {
    nightRef.current = night;
    earthRef.current?.setNight(night);
  }, [night]);

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;

    let earth: Earth | null = null;
    let cancelled = false;
    const cleanups: (() => void)[] = [];

    const placeMarkers = (points: Pick<ScreenPoint, 'x' | 'y' | 'facing'>[]) => {
      points.forEach(({ x, y, facing }, i) => {
        const marker = markerRefs.current[i];
        if (!marker) return;
        const alpha = Math.min(1, Math.max(0, (facing - 0.02) / 0.18));
        marker.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        marker.style.opacity = alpha.toFixed(3);
        marker.style.visibility = alpha > 0 ? 'visible' : 'hidden';
      });
    };

    // Without WebGL the still image stays up; pin the markers to it so places can still be opened.
    const fallback = () => {
      if (cancelled) return;
      setStatus('fallback');
      const pin = () =>
        placeMarkers(places.map((p) => projectHome(p.lat, p.lon, stage.clientWidth, stage.clientHeight)));
      pin();
      const resize = new ResizeObserver(pin);
      resize.observe(stage);
      cleanups.push(() => resize.disconnect());
    };

    import('./earth')
      .then(({ createEarth }) => {
        if (cancelled) return;
        const devicePixels = Math.min(stage.clientWidth, stage.clientHeight) * Math.min(window.devicePixelRatio || 1, 2);
        try {
          earth = createEarth({
            canvas,
            points: places,
            night: nightRef.current,
            reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
            textureSize: devicePixels > 900 ? '4k' : '2k',
            onFrame: placeMarkers,
            onContextLost: fallback,
          });
        } catch {
          fallback();
          return;
        }
        earthRef.current = earth;

        const resize = new ResizeObserver(([entry]) => earth?.setSize(entry.contentRect.width, entry.contentRect.height));
        resize.observe(stage);
        const onScreen = new IntersectionObserver(([entry]) => earth?.setActive(entry.isIntersecting));
        onScreen.observe(stage);
        cleanups.push(() => {
          resize.disconnect();
          onScreen.disconnect();
        });

        const open = places.find((p) => p.id === selectedRef.current);
        if (open) earth.flyTo(open);

        earth.ready.then(() => !cancelled && setStatus('ready'), fallback);
      })
      .catch(fallback);

    return () => {
      cancelled = true;
      cleanups.forEach((cleanup) => cleanup());
      earth?.dispose();
      earthRef.current = null;
    };
  }, [places]);

  useEffect(() => {
    const previous = selectedRef.current;
    selectedRef.current = selected;
    if (selected) setExplored(true);
    const earth = earthRef.current;
    if (!earth) return;
    const place = places.find((p) => p.id === selected);
    if (place) {
      earth.flyTo(place);
      softenCut(canvasRef.current, markersRef.current);
    } else if (previous) {
      if (resetRef.current) earth.home();
      else earth.release();
      softenCut(canvasRef.current, markersRef.current);
    }
    resetRef.current = false;
  }, [selected, places]);

  const reset = (viaKeyboard: boolean) => {
    if (selected) {
      resetRef.current = true;
      onClose(viaKeyboard);
    } else {
      earthRef.current?.home();
      softenCut(canvasRef.current, markersRef.current);
    }
  };

  const toggleNight = () => {
    const next = !night;
    setNight(next);
    try {
      localStorage.setItem(NIGHT_KEY, next ? 'night' : 'day');
    } catch {
      // The choice just won't be remembered.
    }
  };

  return (
    <div
      className="globe"
      ref={stageRef}
      data-status={status}
      data-night={night ? '' : undefined}
      data-explored={explored ? '' : undefined}
    >
      {/* Drag, or focus it and use the arrow keys, to turn the globe. */}
      <canvas ref={canvasRef} className="globe-canvas" role="img" tabIndex={0} aria-label={labels.canvas} />
      {/* The still sits over the canvas and hands over to it; see .globe-poster in globals.css. */}
      <div className="globe-poster" aria-hidden="true" />
      {/* Pointer targets only; the place list beside the globe is the accessible way in. */}
      <div className="globe-markers" aria-hidden="true" ref={markersRef}>
        {places.map((place, i) => (
          <button
            key={place.id}
            type="button"
            tabIndex={-1}
            className="marker"
            data-selected={place.id === selected ? '' : undefined}
            ref={(el) => {
              markerRefs.current[i] = el;
            }}
            onClick={() => onSelect(place.id)}
          >
            <span className="marker-dot" />
            <span className="marker-label">{place.name[lang]}</span>
          </button>
        ))}
      </div>
      <div className="globe-controls">
        <button type="button" aria-label={labels.zoomIn} title={labels.zoomIn} onClick={() => earthRef.current?.zoomBy(0.8)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden />
        </button>
        <button type="button" aria-label={labels.zoomOut} title={labels.zoomOut} onClick={() => earthRef.current?.zoomBy(1.25)}>
          <Minus size={16} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          type="button"
          aria-label={night ? labels.day : labels.night}
          title={night ? labels.day : labels.night}
          onClick={toggleNight}
        >
          {night ? <Sun size={16} strokeWidth={1.75} aria-hidden /> : <Moon size={16} strokeWidth={1.75} aria-hidden />}
        </button>
        {/* A click with no pointer behind it (Enter or Space on the focused button) reports detail 0. */}
        <button type="button" aria-label={labels.reset} title={labels.reset} onClick={(e) => reset(e.detail === 0)}>
          <Compass size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  );
}
