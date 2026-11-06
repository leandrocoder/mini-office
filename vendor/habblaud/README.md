# Arte dos avatares (Habblaud)

Os arquivos em `shared/` e `client/` são copiados de
[marmottajr/habblaud](https://github.com/marmottajr/habblaud) (licença MIT, ver
`LICENSE`; commit em `UPSTREAM_COMMIT`). Eles desenham os personagens em pixel
art direto em código.

Mudanças e arquivos do Mini Office:

- `shared/i18n.ts`: troca o i18n original por uma função `tr` mínima.
- Penteado extra `saiyan` (rótulo "Saiyajin"), que não existe no original:
  template em `client/src/art/character/hair.ts` e o nome adicionado em
  `shared/appearance.ts`, `client/src/art/api.ts`,
  `shared/world/appearance-flat.ts` (peso 0: o sorteio nunca escolhe, só o
  editor) e `client/src/art/character/appearance.ts` (não combina com boné ou
  gorro). O template começa 2 px mais alto que os outros (linha -3), e o
  `bustCanvas` do `entry.ts` sobe o recorte junto para não cortar as pontas.
  Ao atualizar a cópia do upstream, reaplique esses trechos.
- `entry.ts`: API usada pela interface (sorteio, opções do editor, rótulos e
  desenho do avatar). Compilado por `npm run build:avatar` para
  `src/renderer/vendor/habblaud-avatar.js` (global `HabblaudAvatar`).
