// Component tags of @vue-godot/desktop/vue, lower case. A Vite config must
// keep them out of `isCustomElement` (like the @vue-godot/html tags) so they
// resolve to components instead of Godot classes. No Godot import: this file
// loads in Node (vite.config.ts) through '@vue-godot/desktop/tags'.
export const DESKTOP_COMPONENT_TAGS = [
  'desktopwindow',
  'trayicon',
  'traymenuitem',
  'traymenucheckbox',
  'traymenuseparator',
  'traysubmenu',
] as const
