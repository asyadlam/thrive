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

export function useAppShell(active: boolean): void {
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
      });
    };
    root.classList.add('app-shell');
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
      root.classList.remove('app-shell', 'keyboard-open');
      root.style.removeProperty('--shell-h');
      root.style.removeProperty('--shell-top');
    };
  }, [active]);
}

/**
 * For an ordinary scrolling page with fields (Food memory): marks the page while the on-screen keyboard is open, so
 * the bottom navigation steps aside and the page keeps extra room at its end (the last entry can always be seen).
 */
export function useKeyboardRoom(active = true): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const vv = window.visualViewport;
    let fullHeight = window.innerHeight;
    const check = () => {
      const visible = vv ? vv.height : window.innerHeight;
      if (!vv || window.innerHeight - visible < KEYBOARD_PX) fullHeight = Math.max(window.innerHeight, visible);
      const keyboard = fullHeight - visible;
      root.classList.toggle('keyboard-room', keyboard >= KEYBOARD_PX);
      root.style.setProperty('--keyboard-h', `${Math.max(0, Math.round(keyboard))}px`);
    };
    root.classList.add('has-keyboard-room');
    check();
    vv?.addEventListener('resize', check);
    window.addEventListener('resize', check);
    return () => {
      vv?.removeEventListener('resize', check);
      window.removeEventListener('resize', check);
      root.classList.remove('has-keyboard-room', 'keyboard-room');
      root.style.removeProperty('--keyboard-h');
    };
  }, [active]);
}
