# Verifying a UI change

## Always

```bash
npm run typecheck -w apps/mobile && npm test -w apps/mobile
npm run build:web -w apps/mobile      # the web build is what is deployed
npx expo export --platform android    # run inside apps/mobile: native still bundles
```

## In the browser

Run the app (`docker compose up -d`, then `npx expo start --web --port 8081` in `apps/mobile`) and
look at the changed screens at these viewports (CSS px; the set is a project choice):

| Viewport | Stands for |
|---|---|
| 320 x 640 | WCAG reflow floor: nothing cut off, no horizontal scrolling |
| 360 x 740 | Small Android |
| 390 x 844 | iPhone |
| 430 x 932 | Large phone |
| 1280 x 800 | Desktop: not broken |

Emulate touch. Use WebKit as well as Chromium when layout, inputs or focus change.

## States to force

- [ ] Loading (throttle or delay the request)
- [ ] Empty
- [ ] Error with *Reintentar* (stop the API or fail the request)
- [ ] Offline, with and without a saved session
- [ ] Very long names (list, product, person) and a long list
- [ ] Larger text: 200%
- [ ] Focused field, pressed control, disabled and busy button
- [ ] Reduced motion
- [ ] Keyboard only: Tab order and visible focus

## Only a real phone can confirm

State these as unverified and ask for them; a desktop emulation proves none of them.

- Keyboard open and close: what stays visible, gaps or stuck scroll afterwards (iPhone Safari,
  iPhone home screen app, Android Chrome, Android installed app)
- No zoom on focus in iOS
- Password manager offering to fill and to save
- Safe areas around the notch, home indicator and gesture bar
- Install flow, home screen name and icon, update banner
- Haptics, gesture feel and scroll performance
- VoiceOver and TalkBack
