'use client';

import { useEffect, useState } from 'react';

interface NavItem {
  id: string;
  label: string;
}

// Header navigation that marks the section currently crossing the middle of the viewport.
export default function SectionNav({ items, label }: { items: NavItem[]; label: string }) {
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) setActive(entry.target.id);
        });
      },
      { rootMargin: '-45% 0px -50% 0px' },
    );
    // Every section is observed, including ones without a nav link, so the
    // highlight clears when the reader scrolls back above the first linked one.
    document.querySelectorAll('main section[id]').forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);

  // In-page links glide to their section when clicked (scroll-behavior in globals.css), but land at once when
  // followed from the keyboard, where the glide would only hold up the next keystroke. This covers every such
  // link on the page, not just the ones rendered here. A click with no pointer behind it reports detail 0.
  useEffect(() => {
    const root = document.documentElement;
    const onClick = (e: MouseEvent) => {
      if (e.detail !== 0 || !(e.target as Element).closest?.('a[href^="#"]')) return;
      root.style.scrollBehavior = 'auto';
      requestAnimationFrame(() => requestAnimationFrame(() => root.style.removeProperty('scroll-behavior')));
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  return (
    <nav className="site-nav" aria-label={label}>
      {items.map((item) => (
        <a key={item.id} href={`#${item.id}`} aria-current={active === item.id ? 'location' : undefined}>
          {item.label}
        </a>
      ))}
    </nav>
  );
}
