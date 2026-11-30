# Avatar art (Habblaud)

The files in `shared/` and `client/` are copied from
[marmottajr/habblaud](https://github.com/marmottajr/habblaud) (MIT license, see
`LICENSE`; commit in `UPSTREAM_COMMIT`). They draw the characters in pixel art
straight in code.

Mini Office changes and files:

- `shared/i18n.ts`: replaces the original i18n with a minimal `tr` function.
- Extra `saiyan` hairstyle (label "Saiyajin"), which doesn't exist upstream:
  template in `client/src/art/character/hair.ts` and the name added in
  `shared/appearance.ts`, `client/src/art/api.ts`,
  `shared/world/appearance-flat.ts` (weight 0: random picks never choose it,
  only the editor does) and `client/src/art/character/appearance.ts` (doesn't
  combine with a cap or beanie). The template starts 2 px higher than the
  others (row -3), and `bustCanvas` in `entry.ts` moves the crop up with it so
  the tips aren't cut off. When updating the upstream copy, reapply these parts.
- `entry.ts`: API used by the UI (random picks, editor options, labels and
  avatar drawing). Built by `npm run build:avatar` into
  `src/renderer/vendor/habblaud-avatar.js` (global `HabblaudAvatar`).
