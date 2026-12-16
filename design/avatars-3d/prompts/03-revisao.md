# Prompt: revisar um avatar 3D

> Troque `<pasta>` e envie depois de gerar o modelo.

Abra `reference.png`, `front.png`, `quarter.png`, `side.png` e `back.png` de `design/avatars-3d/<pasta>/` e **olhe cada
imagem**. O script terminar sem erro não prova que o modelo está bom. Corrija o código em `kit/` e gere de novo até
todos os itens passarem:

- [ ] Dá para reconhecer o personagem ao lado da sprite, de frente, de lado e de costas.
- [ ] As cores batem com o `look.json` e nenhuma peça foi esquecida.
- [ ] O que é assimétrico está do lado certo (detalhe da camiseta, risco do cabelo, laço).
- [ ] Os olhos, a boca e as bochechas aparecem inteiros; o cabelo não cobre os olhos.
- [ ] De perfil, dá para ver o rosto: olho, bochecha e nariz.
- [ ] Nenhuma peça atravessa outra e não há buraco entre cabeça, pescoço, roupa e membros.
- [ ] Bordas lisas, sem serrilhado nem degrau, principalmente no cabelo e nas barras da roupa.
- [ ] Nenhuma sombra projetada, e o tom é o mesmo de frente e de costas.
- [ ] Os pés estão em `z = 0` e nada é cortado pela câmera.
- [ ] O `.blend` abre e o `.glb` traz só o personagem, sem câmera.

Depois abra a página de teste (`preview/index.html`) e olhe **cada animação** por mais de um lado. Para ver vários
quadros de uma vez, use o endereço com `#sheet=<pasta>&clips=walk,sit&n=8&w=340&dist=6&yaw=35`:

- [ ] Nada rasga, vira do avesso nem atravessa o corpo, principalmente saia, mangas e cabelo comprido.
- [ ] Andando, o pé no chão não desliza.
- [ ] Sentado, encaixa na cadeira e no sofá; digitando, as mãos ficam sobre o teclado.
- [ ] O último quadro emenda com o primeiro.

Na entrega, conte o que não passou ou ficou diferente da sprite.

Se o modelo sair chapado, sem volume, veja no Shader Editor se a normal chega ao cálculo do tom: a ordem das entradas
dos nós muda entre versões do Blender, então ligue pelo nome (`inputs["Vector"]`), não pelo número.

Para ver muitos avatares ou combinações lado a lado, use
`#gallery=[{"hairStyle":"afro","accessory":"headphones"}]&yaws=0,40,90,180` (um item por linha da imagem).
