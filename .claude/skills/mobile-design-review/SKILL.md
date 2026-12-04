---
name: mobile-design-review
description: >-
  Screen-by-screen mobile design and usability review of this app, producing findings with evidence,
  the standard they break, a fix and a priority. Use it whenever asked to review, audit or check the
  design, UI, UX, usability or accessibility of apps/mobile or of one of its screens, or to look for
  UI defects ("repasa el diseño", "revisa la pantalla de ofertas", "something looks off").
---

# Mobile design review

A review reports; it does not change app code unless asked. The rules being checked live in the
`mobile-ui` skill and its references: read them first, and cite them or the standard they cite.

## Scope

Screens: login, register, Lista, Buscar, Ofertas, Menú, Recetas, Perfil/household, category list,
category detail, offline screen. Shared: app header, bottom tabs, dialogs, toasts, install and
update banners. Add any screen that appeared since this list was written (`src/app/`).

## Method

1. Read the screen's code and the components it uses.
2. Run it and look at it at 320, 360 and 390 px wide (`mobile-ui` verification reference), forcing
   loading, empty, error and offline, long names, a long list and larger text.
3. Measure instead of guessing: bounding boxes for touch targets, computed contrast for colours,
   a Tab walk for focus order, the accessibility tree for names, roles and states.
4. Keep a screenshot or a `file:line` for every finding. No evidence, no finding.

## Checklist (run per screen)

**Layout**
- [ ] No horizontal scroll or clipped content at 320 px
- [ ] Safe areas respected at top, bottom and sides
- [ ] Consistent spacing, radii and type scale with the other screens; only theme tokens
- [ ] Wide screens: content capped and centred

**Reach and touch**
- [ ] Targets at least 48 x 48 (44 minimum), measured; `hitSlop` does not count on web
- [ ] At least 8 between targets
- [ ] Frequent actions reachable by a thumb
- [ ] Pressed feedback everywhere
- [ ] Every gesture has a visible alternative and is discoverable

**Forms and keyboard**
- [ ] 16 px inputs, right keyboard, return key and autofill
- [ ] Field and action visible with the keyboard open
- [ ] Labels that persist; errors next to the field
- [ ] No double submission

**States**
- [ ] Loading, empty, error with retry, offline, busy and disabled all designed
- [ ] Feedback after every action; failures explained
- [ ] Destructive actions confirmed or undoable

**Navigation**
- [ ] Back works from the button, the system gesture and after a reload
- [ ] Current location is clear; tabs are navigation only
- [ ] Dialogs: one at a time, cancellable, back and Escape close them

**Accessibility**
- [ ] Text 4.5:1 (large 3:1), meaningful graphics and focus 3:1
- [ ] Names, roles and states exposed on web
- [ ] Status messages announced
- [ ] 200% text usable
- [ ] Keyboard operable with visible focus
- [ ] Reduced motion respected; no information by colour or motion alone

**PWA**
- [ ] Standalone mode has its own way out of every screen
- [ ] Nothing pinned under the home indicator or the notch

**Performance**
- [ ] Long lists virtualised, no layout jumps from images, no blank screen while loading

## Finding format

| Field | Content |
|---|---|
| Id | `F-01`, ... |
| Screen | Screen or component |
| Problem | What a user experiences |
| Evidence | Screenshot path, measurement or `file:line` |
| Standard | WCAG criterion, HIG / Material page, or `mobile-ui` rule |
| Fix | Concrete change |
| Priority | High: blocks or misleads a user, or fails WCAG AA on a main flow. Medium: daily friction. Low: polish |
| Ticket | Key of the task that tracks it |

End with what could only be confirmed on a real iPhone or Android phone.
