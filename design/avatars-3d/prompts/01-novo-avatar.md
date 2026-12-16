# Prompt: criar o modelo 3D de um avatar

> Troque `<NOME>` e `<pasta>` (nome em minúsculas, sem acento nem espaço) e envie junto com `00-estilo.md`.

Crie a versão 3D do avatar de **<NOME>** em `design/avatars-3d/<pasta>/`, no mesmo estilo da Larissa.

1. **Aparência.** Ache o objeto `appearance` de <NOME> nos dados do Mini Office: um JSON por funcionário em
   `data/agents/`, dentro da pasta de dados do app (no Mac, `~/Library/Application Support/mini-office`). Só leia, não
   altere. Copie para `<pasta>/look.json` o `name` e os campos que existem em `larissa/look.json`, mais nada: o arquivo
   original tem informações que não devem ir para o repositório.
2. **Referência.** Rode `sprite_reference.js` com esse `look.json` e **olhe a imagem** antes de modelar. Anote o que
   identifica o personagem: silhueta do cabelo, acessório, detalhe da roupa.
3. **Peças.** O `build_avatar.py` para e lista as peças que o kit ainda não tem. Para cada uma, siga `02-nova-peca.md`.
   O esqueleto e as animações já servem: não crie nada específico para este personagem. Não troque por uma parecida sem avisar.
4. **Geração.** Rode `build_avatar.py -- <pasta>`. Se o Blender do usuário estiver aberto, gere em segundo plano
   (`--background`) e não mexa na cena dele sem perguntar.
5. **Revisão.** Siga `03-revisao.md`, corrija e gere de novo até passar.
6. **Kit.** Se entrou peça nova, gere também o `build_kit.py` e a página de teste.
7. **Entrega.** Mostre `front.png`, diga onde está o `.blend` e conte o que ficou diferente da sprite.
