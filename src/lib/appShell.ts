/*
  A fixed-height "app shell" for screens with a typing bar at the bottom (the Talk chat): the screen is exactly the
  part of the viewport you can see, the page itself never scrolls, and only the message list inside it does. The
  header stays at the top and the typing bar at the bottom, always.

  The height follows what's actually visible: 100dvh (100vh on older browsers) in CSS, and while the shell is on,
  the visualViewport API gives the exact visible height and offset, so when the keyboard opens the bar sits
  right on top of it (the bottom navigation steps aside meanwhile) and when it closes everything goes back.
*/
import { useEffect } from 'react';

/** The keyboard counts as open when the visible height is this much shorter than the full screen. */
const KEYBOARD_PX = 140;

/**
 * `chat`: the Talk chat (only its message list scrolls, the typing bar is pinned).
 * `page`: an ordinary page with fields (Food memory): the page's content scrolls inside the shell, so the header
 * and the tab bar never move with it, not even while the keyboard is open.
 */
export function useAppShell(active: boolean, mode: 'chat' | 'page' = 'chat'): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const vv = window.visualViewport;
    let fullHeight = window.innerHeight;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const visible = vv ? vv.height : window.innerHeight;
        // The tallest the screen has been without the keyboard (Android shrinks innerHeight too; iOS doesn't).
        if (!vv || window.innerHeight - visible < KEYBOARD_PX) fullHeight = Math.max(window.innerHeight, visible);
        const keyboard = fullHeight - visible >= KEYBOARD_PX;
        root.style.setProperty('--shell-h', `${Math.round(visible)}px`);
        root.style.setProperty('--shell-top', `${Math.round(vv ? vv.offsetTop : 0)}px`);
        root.classList.toggle('keyboard-open', keyboard);
        if (window.scrollY !== 0 && !keyboard) window.scrollTo(0, 0); // nothing left over when the keyboard closes
        if (keyboard) keepFieldInView();
      });
    };
    const shellClass = mode === 'chat' ? 'app-shell' : 'page-shell';
    root.classList.add(shellClass);
    // Page mode: when the keyboard opens, the field being typed in stays in view inside the scrolling content.
    const keepFieldInView = () => {
      const el = document.activeElement as HTMLElement | null;
      if (mode === 'page' && el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) el.scrollIntoView({ block: 'center' });
    };
    fit();
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);
    window.addEventListener('resize', fit);
    window.addEventListener('orientationchange', fit);
    return () => {
      cancelAnimationFrame(frame);
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
      window.removeEventListener('resize', fit);
      window.removeEventListener('orientationchange', fit);
      root.classList.remove(shellClass, 'keyboard-open');
      root.style.removeProperty('--shell-h');
      root.style.removeProperty('--shell-top');
    };
  }, [active, mode]);
}
