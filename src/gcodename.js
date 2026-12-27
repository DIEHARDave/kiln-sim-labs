// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026  Hunter Laux
/**
 * Whether a G-code file's name is one below the G-code folder: plain parts
 * between slashes, no way out of it, and a name Klipper prints. The page's
 * URLs and klippy's file system read "a///../b" differently, so a name with
 * such parts could be fetched from one place and written to another.
 * @param {string} name
 */
export function safeGcodeName(name) {
  return /\.(gcode|gco|g)$/i.test(name) && !/[\\\0]/.test(name)
    && name.split('/').every((p) => p !== '' && p !== '.' && p !== '..');
}

/** Text as HTML shows it, for a template that goes into innerHTML */
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
