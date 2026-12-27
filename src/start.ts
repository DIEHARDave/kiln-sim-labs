// The page's start: pick a printer (src/start/pick.ts), or the simulator on
// the one the address names.
//
// Copyright (C) 2026  Hunter Laux
// This file may be distributed under the terms of the GNU GPLv3 license.

// the fonts ship with the page: no requests to a font service
import '@fontsource/noto-sans/latin-400.css';
import '@fontsource/noto-sans/latin-600.css';
import '@fontsource/noto-sans/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import './style.css';
import { klipperSupported } from './emu/klippersession';
import { needsPick, showPick } from './start/pick';

if (import.meta.env.VITE_SITE === '1') {
  // the kilnos.org build: a way back to the site
  const home = document.createElement('a');
  home.href = '/';
  home.className = 'site-home';
  home.textContent = 'kilnos.org';
  document.querySelector('header.top')?.prepend(home);
}

if (needsPick(location.search)) showPick(klipperSupported());
else void import('./main');
