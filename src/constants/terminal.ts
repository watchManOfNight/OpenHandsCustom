/**
 * Sandbox terminal route.
 *
 * Kept in its own module so the sidebar can link to it without importing the
 * terminal feature: that module pulls in xterm and its stylesheet, which must
 * stay out of the sidebar's eager graph.
 */
export const TERMINAL_PATH = "/terminal";
