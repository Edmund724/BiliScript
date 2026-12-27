---
name: adaptive
description: Adapt Android Compose UIs across phones, tablets, foldables, desktop, TV, Auto and XR: letterboxing, window resizing, nav rails, Navigation 3 panes, Grid, FlexBox, MediaQuery, state, media, keyboard shortcuts, tooltips and cursors.
license: Complete terms in LICENSE.txt
metadata:
  author: Google LLC
  last-updated: '2026-12-05'
  keywords:
  - android
  - ui
  - adaptive
  - Grid
  - FlexBox
  - MediaQuery
  - navigation
  - foldables
  - state
  - resizability
  - configuration-changes
  - keyboard shortcuts
  - tooltips
  - custom cursors
  - letterboxing
  - letterbox
---

## Prerequisites

The app must:

- Use Compose for all screens. If it's still using Fragments or Views, suggest using the XML to Compose skill to migrate those screens.
- Use Jetpack Navigation 3. If it doesn't, suggest the Navigation 3 skill to migrate the app.

## Adaptive layout

Apply the sections for the requested form factors and features.

- [Verify the current UI](references/previews.md) with screenshot tests across form factors. Add Compose Preview Screenshot Testing if needed.
- For black bars or compatibility mode follow [letterboxing](references/letterboxing.md).
- For navigation bars, rails and visibility use [adaptive navigation](references/navigation-bars.md). Deactivate mobile full-screen detail on larger screens.
- Use [Navigation 3 scenes](references/panes.md) for list-detail or supporting panes and verify them with screenshots.
- [Adjust columns](references/lists.md) for lazy lists and non-lazy grids.
- Preserve [UI, scroll, navigation and playback state](references/state.md) across rotation, resizing and folding.
- For [foldables](references/foldables.md), consider posture and the hinge.

## Hide App Bars when scrolling

In an app with multiple top-level destinations, each screen must manage its own
app bar state independently. There are two main scroll behaviors:

- `exitUntilCollapsedScrollBehavior`: Hides on scroll down, stays hidden while you scroll up until you reach the very top (0 offset).
- `enterAlwaysScrollBehavior`: Hides on scroll down, shows immediately on scroll up.

## Desktop

For requested [keyboard shortcuts](references/keyboard_shortcuts.md), [tooltips](references/tooltips.md) or [custom cursors](references/custom_cursors.md), apply the corresponding guide. First inventory every target in the app, implement all targets and recheck the list.

## Verification

Build the app and run the local tests. If the project has screenshot tests, run
them but DO NOT update the reference images. Prompt the user to do this after
they have viewed the screenshot diffs.

## Additional documentation for experimental adaptive APIs

The following APIs are available from Compose 1.11.0.

### FlexBox

Check the FlexBox documentation:

- [Overview](references/android/develop/ui/compose/layouts/adaptive/flexbox/index.md)
- [Get started - setup](references/android/develop/ui/compose/layouts/adaptive/flexbox/get-started.md)
- [Set container behavior](references/android/develop/ui/compose/layouts/adaptive/flexbox/container-behavior.md)
- [Set item behavior](references/android/develop/ui/compose/layouts/adaptive/flexbox/item-behavior.md)

## MediaQuery

Check the [MediaQuery documentation](references/android/develop/ui/compose/layouts/adaptive/mediaquery/index.md) when you need to query the device's
screen size, pointer precision, keyboard type, whether it has cameras or
microphones, and other device capabilities.

## Grid

Check the Grid documentation when you need to display a fixed number of items in
a grid layout:

- [Overview](references/android/develop/ui/compose/layouts/adaptive/grid/index.md)
- [Get started - setup](references/android/develop/ui/compose/layouts/adaptive/grid/get-started.md)
- [Set container properties](references/android/develop/ui/compose/layouts/adaptive/grid/container-properties.md)
- [Set item properties](references/android/develop/ui/compose/layouts/adaptive/grid/item-properties.md)
