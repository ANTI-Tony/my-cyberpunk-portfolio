'use client';

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import Globe from './globe/Globe';
import { formatCoordinates, places } from '@/content/places';
import { ui, type Lang } from '@/content/profile';

// How the view now showing arrived: with the page ('load'), rising into place, sliding in from the side it
// was stepped to from, cross-fading, or without any motion. The CSS for each is under "Motion" in globals.css.
type Enter = 'load' | 'rise' | 'next' | 'prev' | 'fade' | 'none';

// A second change this soon after the last is someone clicking through: it lands at once instead of
// starting another animation on top of the one still running.
const RAPID = 300;

// A click with no pointer behind it (Enter or Space on a focused button) reports detail 0.
const viaKeyboard = (e: MouseEvent) => e.detail === 0;

// Landing view: name and introduction on the left, the globe on the right.
// Opening a place swaps the introduction for that place's card, like a map's side panel.
export default function Hero({ lang, head, intro }: { lang: Lang; head: ReactNode; intro: ReactNode }) {
  const t = ui[lang].globe;
  const [{ selected, enter }, setView] = useState<{ selected: string | null; enter: Enter }>({
    selected: null,
    enter: 'load',
  });
  const index = places.findIndex((p) => p.id === selected);
  const place = index >= 0 ? places[index] : null;

  const heroRef = useRef<HTMLElement>(null);
  const globeRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const listRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const returnTo = useRef<string | null>(null);
  const lastChange = useRef(0);

  // Every way of changing the view comes through here, so they are all timed alike. Changes made from the
  // keyboard are never animated (the keys are for moving fast), nor are changes in quick succession.
  const show = (id: string | null, how: Enter, instant: boolean) => {
    const now = performance.now();
    const rapid = now - lastChange.current < RAPID;
    lastChange.current = now;
    setView({ selected: id, enter: instant || rapid ? 'none' : how });
  };

  const open = (id: string, instant = false) => {
    if (id !== selected) show(id, place ? 'fade' : 'rise', instant);
  };
  const step = (delta: number, instant = false) =>
    show(places[(index + delta + places.length) % places.length].id, delta > 0 ? 'next' : 'prev', instant);
  const close = (instant = false) => {
    returnTo.current = selected;
    show(null, 'rise', instant);
  };
  // On narrow screens the list sits below the globe, so bring the globe into view to watch it turn.
  const openFromList = (id: string, e: MouseEvent) => {
    const instant = viaKeyboard(e);
    open(id, instant);
    if (matchMedia('(max-width: 860px)').matches) {
      globeRef.current?.scrollIntoView({ block: 'start', behavior: instant ? 'instant' : 'auto' });
    }
  };

  // Move focus into the card when it opens, and back to the place in the list when it closes.
  useEffect(() => {
    if (place) {
      titleRef.current?.focus({ preventScroll: true });
    } else if (returnTo.current) {
      listRefs.current[returnTo.current]?.focus({ preventScroll: true });
      returnTo.current = null;
    }
  }, [place]);

  useEffect(() => {
    if (!place) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      // Only while the reader is in the hero, not anywhere further down the page.
      const target = e.target as Node;
      if (target !== document.body && !heroRef.current?.contains(target)) return;
      if (e.key === 'Escape') close(true);
      else if (e.key === 'ArrowRight') step(1, true);
      else if (e.key === 'ArrowLeft') step(-1, true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <section className="hero" id="top" ref={heroRef}>
      <div className="wrap hero-grid">
        <div className="hero-head">{head}</div>

        <div className="hero-body">
          {place ? (
            <article
              className="place-card swap"
              data-enter={enter === 'rise' ? enter : 'none'}
              aria-labelledby="place-title"
            >
              <div className="place-bar">
                <button type="button" className="place-back" onClick={(e) => close(viaKeyboard(e))}>
                  <ArrowLeft size={15} strokeWidth={1.75} aria-hidden />
                  {t.back}
                </button>
                <div className="place-step">
                  <button type="button" onClick={(e) => step(-1, viaKeyboard(e))} aria-label={t.prev} title={t.prev}>
                    <ArrowLeft size={15} strokeWidth={1.75} aria-hidden />
                  </button>
                  <span>
                    {index + 1} / {places.length}
                  </span>
                  <button type="button" onClick={(e) => step(1, viaKeyboard(e))} aria-label={t.next} title={t.next}>
                    <ArrowRight size={15} strokeWidth={1.75} aria-hidden />
                  </button>
                </div>
              </div>
              {/* Stepping replaces only this part, so the buttons above stay still under the pointer. */}
              <div
                className="place-view swap"
                key={place.id}
                data-enter={enter === 'next' || enter === 'prev' || enter === 'fade' ? enter : 'none'}
              >
                <p className="place-meta">
                  {place.country[lang]}
                  {place.period && ` · ${place.period[lang]}`}
                </p>
                <h2 className="place-title" id="place-title" tabIndex={-1} ref={titleRef}>
                  {place.name[lang]}
                </h2>
                <p className="place-coords">{formatCoordinates(place)}</p>
                {place.note && <p className="place-note">{place.note[lang]}</p>}
              </div>
            </article>
          ) : (
            <div className="hero-home swap" data-enter={enter === 'load' || enter === 'rise' ? enter : 'none'}>
              {intro}
              <div className="places">
                <h2 className="places-label">{t.places}</h2>
                <ul className="places-list">
                  {places.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        ref={(el) => {
                          listRefs.current[p.id] = el;
                        }}
                        onClick={(e) => openFromList(p.id, e)}
                      >
                        {p.name[lang]}
                        <span>{p.country[lang]}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="globe-hint">{t.hint}</p>
              </div>
            </div>
          )}
        </div>

        <div className="hero-globe" ref={globeRef}>
          <Globe
            lang={lang}
            places={places}
            selected={selected}
            onSelect={open}
            onClose={close}
            labels={{
              zoomIn: t.zoomIn,
              zoomOut: t.zoomOut,
              reset: t.reset,
              day: t.day,
              night: t.night,
              canvas: t.canvas,
            }}
          />
        </div>
      </div>
    </section>
  );
}
