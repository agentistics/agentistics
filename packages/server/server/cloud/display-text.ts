/**
 * The ONE rule for text another computer wrote and a person will read: control characters and bidi controls
 * (U+202A–202E, U+2066–2069, U+200E/F, U+061C) are removed from what is SHOWN. The stored value is never rewritten.
 * `cloud-routes.ts`'s `text()` and the viewer-facing tunnel filters both go through it.
 * Written with \u{…} escapes on purpose: a literal bidi character in source is invisible in review.
 */
const UNSAFE = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{61c}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu

export const displayText = (v: string): string => v.replace(UNSAFE, '')

/**
 * The same rule for BODY text a viewer reads as several lines (a chat turn, a tool's output, a task description, a
 * comment): tab and line feed are layout, not controls, and removing them joins every line of a message into one.
 */
const UNSAFE_BODY = /[\u{0}-\u{8}\u{b}-\u{1f}\u{7f}-\u{9f}\u{61c}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu
export const displayBody = (v: string): string => v.replace(UNSAFE_BODY, '')
