# @vue-godot/ui

Base components for Vue apps on [`@vue-godot/dom`](../dom/README.md) that behave as the ones of a
native app: a page that slides in at once, pages that a finger swipes, a list that a fast throw
does not stop.

A component here follows three rules:

- A motion never waits for data. The page slides in at once with its content, and what a server
  sends comes after the motion.
- The engine moves things, not the script. Motions are CSS transitions, and swipes are scroll
  snap. A slow script does not stop them.
- One frame makes a small part only. Lists make a few rows in a frame, and a heavy row comes in
  parts. A page that does not show renders only while the app rests, and a push or a pop leaves it alone.

They use standard DOM and CSS, so they also run in a browser.

## Installation

```sh
npm install @vue-godot/ui
```

```ts
import { NavigationStack, TabPager, VirtualList } from '@vue-godot/ui'
import '@vue-godot/ui/style.css'
```

## Pages

`NavigationStack` shows the page that `entry` names. It works with any router: give it the current
route, and say what led there.

```vue
<NavigationStack
  :entry="{ key: route.fullPath, root: isTab(route.path) }"
  :action="action"
  edge-swipe
  @back="router.back()"
>
  <template #default="{ entry }">
    <PageOf :entry="entry"></PageOf>
  </template>
  <template #fallback>
    <PageSkeleton></PageSkeleton>
  </template>
</NavigationStack>
```

| Prop, slot or event | What it does                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `entry`             | `{ key, root }`. One key is one page. A `root` page belongs to the tab bar: it stays, and a change to it has no motion   |
| `action`            | `push`, `pop` or `replace`. Without it, a key that is in the stack pops, and any other key pushes                        |
| `edgeSwipe`         | A drag from the left edge goes back. Android has its own gesture for this, so use it on iOS                              |
| `keep`              | How many pushed pages stay after the user left them, so that the same key comes back from memory                         |
| `keepSize`          | How many elements those pages have together at most, 1500 by default. The last page always stays                         |
| `limit`             | How many pushed pages keep their content, 8 by default. The stack makes older ones again when the user goes back to them |
| `animated`          | `false` changes pages without a motion. The stack also does that when the user prefers reduced motion                    |
| `#fallback`         | What a page shows when its async `setup` runs for longer than 150 ms                                                     |
| `@back`             | The user swiped the page away. Go back in the router                                                                     |
| `@settled`          | The page shows and nothing moves                                                                                         |

Each page has its own scroll box and keeps its place. `window.scrollY`, `window.scrollTo` and the
`scroll` event of the window are about the box of the top page. `onActivated` and `onDeactivated`
run in the components of a page as in `<KeepAlive>`. `usePageScope()` gives a component `active`
and `scroller` of its page.

`TabPager` puts pages side by side. `keys` are the pages and `v-model` is the open one. The pages
beside it get their content while the app rests, and the other ones when they open; before that up
to two pages on each side show `#placeholder`, as soon as nothing moves. `:ahead="false"` makes each
page only when it opens. The pager reaches at least to the end of the window, so a swipe also works
on an empty page. All pages scroll
with the box around the pager, and each one keeps its own place. `stickyTop` is the height of what
stays above the pages, and `@progress` tells the place between two pages for a mark that moves with
the finger.

`RefreshControl` goes at the top of a page. A pull at the top calls `refresh`, and the spinner
turns until its promise ends.

## Work that waits

Scripts and drawing share a thread, so what can wait must not come in the middle of a motion.

| Function                   | What it does                                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `afterInteractions(limit)` | Resolves when nothing moves, at once if nothing does, and after `limit` ms at the latest. Use it on the answer of a server |
| `beginInteraction()`       | Says that something moves. Call the function that it returns at the end. The components here already do this               |
| `untilAtRest(quiet)`       | Resolves when nothing moves and no touch or scroll came for `quiet` ms. Use it for work that the user does not see         |

The components of a covered page and of a closed tab keep their state, but their renders wait for
`untilAtRest()` or until the page shows again. An answer for a page that nobody sees does not stop
the one that the user scrolls.

## Lists

```vue
<VirtualList
  :items="posts"
  :item-key="(post) => post.id"
  :estimate="420"
  @end="loadMore"
>
  <template #default="{ item }">
    <PostCard :post="item"></PostCard>
  </template>
</VirtualList>
```

The list has only the rows in and near the window. Rows can have any height and can change it.

| Prop or event | What it does                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| `estimate`    | The height of a row before the list measured one                                                               |
| `overscan`    | The rows above and below the window, as a part of its height. 1 by default                                     |
| `perFrame`    | The new rows, or parts of rows, in one frame. 1 by default                                                     |
| `stages`      | The frames that one new row takes. In the row, `useRowStage()` counts from 0, so it can add a part in each one |
| `gap`         | The space below each row in pixels                                                                             |
| `@end`        | The window is near the end. It comes once for each length of `items`                                           |

A row renders again only when its item changes. `scrollToIndex(index)` on the component brings a
row to the top.

## Controls

| Component           | What it is                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `NavigationBar`     | The bar at the top of a page, with `title`, `back` and `#trailing`                             |
| `TabBar`            | The bar at the bottom, with `tabs`, `v-model` and `#icon`. `@again` is a press on the open tab |
| `SegmentedControl`  | A few choices in one row. Give it `progress` of a `TabPager` to move the mark with the finger  |
| `Sheet`             | A panel from the bottom with `v-model:open`. A drag, a press beside it and Escape close it     |
| `Button`            | `variant` is `filled`, `tinted`, `plain` or `danger`, with `loading` and `block`               |
| `Pressable`         | Any content that reacts to a press at once                                                     |
| `Switch`            | On and off, with `v-model`                                                                     |
| `TextField`         | One line of text with `label` and `error`. `@submit` is Enter                                  |
| `ListItem`          | A row with `title`, `detail`, `#leading`, `#trailing` and `chevron`                            |
| `ActivityIndicator` | A turning ring                                                                                 |
| `Skeleton`          | A gray box in the place of content that is on its way                                          |

`followDrag(element, { start, move, end })` is the gesture under these components. `start` decides
whether the drag is yours, and `end` gets its speed.

## Colors and layers

Set these variables on `:root` or on any element. There are values for a dark theme.

`--vg-accent`, `--vg-danger`, `--vg-surface`, `--vg-page`, `--vg-text`, `--vg-text-soft`,
`--vg-line`, `--vg-fill`, `--vg-shade`, `--vg-bar-height`

`--vg-stack-layer` and `--vg-stack-pushed-layer` are the `z-index` of root pages and of pushed
ones. Put a tab bar between them, so that a pushed page covers it.

## Development

```sh
npm test --workspace=packages/ui
```

The tests run on a fake engine without layout. They need the builds of `packages/browser`,
`packages/css` and `packages/dom`.
