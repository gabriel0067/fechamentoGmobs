# Contexto do projeto — Fechamentos GMOBS

> Migração em preparação (16/09/2026): esta cópia de trabalho está na branch `migration/neon-vercel`. O site Cloudflare em produção e a branch `main` permanecem intocados. A versão de migração usa Next.js nativo, Neon PostgreSQL e transferência do estado em partes compatíveis com a Vercel. O backup real dos seis conjuntos D1 e a validação no Neon ainda são obrigatórios antes de qualquer corte. Consulte `MIGRACAO_NEON_VERCEL.md`. A troca de hospedagem, por si só, não elimina o custo de carregar e salvar conjuntos inteiros.

> Atualização de 20/09/2026: o backup consolidado foi validado no Neon e a branch de migração foi promovida manualmente à produção em `https://fechamento-gmobs.vercel.app/`. O site antigo continua intacto. A configuração de acompanhamento automático da produção na Vercel ainda aponta para `main`; futuras publicações desta branch exigem promoção manual. Os dados da cópia consolidada são de 20/09 às 12h20 BRT, sem sincronização automática posterior com o site antigo.

> Otimização de transferência em 11/10/2026: os estados grandes `closing` e `romaneios` foram mantidos como cópias legadas intactas, mas a sincronização ativa passou a separar dados importados (`closing-data` e `romaneio-data`) das alterações operacionais menores (`closing-ops` e `romaneio-ops`). Assim, uma baixa, capa, observação ou ticagem não reenvia nem força outros computadores a baixar novamente todos os relatórios importados. A primeira abertura após a atualização migra os blocos de forma aditiva, sem apagar os registros antigos; os backups completos passaram a incluir tanto os blocos atuais quanto os legados.

## Objetivo

Este projeto transforma o processo de fechamento de transportadoras/parceiras em um fluxo web simples. O usuário importa um relatório geral em Excel ou CSV, confere os registros separados por parceira e exporta um arquivo Excel separado para cada transportadora escolhida.

Este documento existe para permitir a continuidade do trabalho em outra máquina ou em uma nova conversa com o Codex sem precisar reexplicar o projeto desde o início.

## Estado atual em 25/08/2026

- O projeto foi colocado no Git e enviado ao GitHub.
- A branch de trabalho é `main`.
- O primeiro commit é `24ea783` (`first commit`).
- A interface principal já está implementada em React/TypeScript.
- O fluxo Importar → Prévia → Exportar já está programado.
- O projeto antigo foi preservado em `legacy/site/` somente como referência.
- A persistência em nuvem foi implementada com Cloudflare D1. `.openai/hosting.json` declara a ligação lógica `DB`, `db/schema.ts` define `cloud_state_chunks` e a migração correspondente fica em `drizzle/`.
- No endereço local, os dados importados continuam sendo guardados no IndexedDB do navegador, no banco `gmobs-closing-storage`, usando a chave lógica `gmobs-closing-v3`. No site publicado, o Cloudflare D1 é a única fonte operacional: nenhum relatório ou histórico é restaurado do armazenamento do navegador.
- As bipagens, a tabela de TDE, os cadastros manuais, os remetentes do `MAEX ADICIONAL` e o histórico de faturamento também ficam no D1 compartilhado no endereço publicado.
- A importação e a tela separada de romaneios estão implementadas e validadas localmente, mas ainda não foram publicadas; aguardam aprovação visual do usuário.
- Em `Romaneios > Fechamento`, o fechamento de motorista agora abre uma prévia antes da geração, permite ajustar a cidade atendida e adicionar observação por dia, e exporta um PDF separado para cada motorista selecionado.
- O endereço publicado é acessível pela internet, mas a interface e a API exigem login próprio. A sessão é assinada no servidor e mantida em cookie HttpOnly.
- Em 16/09/2026, a importação do relatório geral foi corrigida para remover uma referência indevida a `backup` que gerava o aviso técnico `backup is not defined` e impedia a nova planilha de substituir a anterior. Na mesma correção, a bipagem da prévia e dos romaneios passou a usar índices em memória para evitar varreduras repetidas em listas grandes, reduzindo o atraso entre bipar e marcar o documento.
- Ainda em 16/09/2026, a sincronização automática foi ajustada para não aplicar recarregamento do banco enquanto o operador está usando a tela ou tem marcações de romaneio não gravadas. O salvamento em nuvem continua ativo, mas a leitura remota fica adiada até a tela ficar ociosa para não derrubar a operação entre computadores.

## O que foi construído

### 1. Importação de relatórios

Em `app/excel.ts`, o sistema:

- aceita `.xls`, `.xlsx` e `.csv`;
- procura automaticamente a melhor linha de cabeçalhos nas primeiras 35 linhas de todas as abas;
- reconhece nomes alternativos de colunas, com ou sem acentos;
- entende datas do Excel, datas brasileiras e datas em texto;
- converte valores monetários brasileiros, inclusive com `R$`, ponto de milhar e vírgula decimal;
- exige que o relatório tenha CTE, NF ou Minuta identificável;
- ignora linhas de totalização;
- inclui registros entregues, reentregas e complementos de frete quando há status reconhecido (`ET`, `RE`, `CF`, `ENTREGUE`, `REENTREGA` ou `COMPLEMENTO DE FRETE`);
- informa quantos registros ficaram fora do fechamento.

Os campos reconhecidos incluem parceira e CNPJ do redespacho, ocorrência, status, data de emissão, data de entrega, MDe/documento, CTE, chave do CTE, nota fiscal/minuta, remetente e CNPJ, destinatário e CNPJ, cidade, peso, volumes, observação, fretes, TDE, TDA, TRT, reentrega, dedicado, ajuste e total informado.

No cartão `Relatório geral`, a tela mostra sempre a maior `Data de Emissão` encontrada na coluna F do último arquivo importado. Essa informação é salva junto com os metadados do relatório no endereço local e no estado `closing` do banco publicado. Para dados antigos sem esse metadado, a maior data é reconstruída automaticamente a partir dos registros atuais.

#### Lista de taxas TDE

A primeira página possui uma segunda importação específica para a lista de TDE. O formato aprovado contém:

- `NOME`: nome ou razão social do cliente;
- `CNPJ`: identificador usado no cruzamento;
- uma coluna monetária para cada transportadora, como `ARGIUS`, `FITLOG`, `MAEX`, `TADEX`, `LOVATO` e `TRD`.

O sistema lê todas as abas e procura, nas primeiras 20 linhas, uma linha que contenha `NOME`, `CNPJ` e ao menos uma coluna de taxa. Cada linha é transformada em combinações CNPJ + transportadora + valor. No relatório GMOBS, o cruzamento é feito contra o campo `CNPJ Destinatário`; quando CNPJ e transportadora coincidem, o valor da lista substitui o TDE original do registro para a prévia e exportação.

O CNPJ é comparado somente pelos dígitos. Como o Excel pode transformar CNPJs iniciados por zero em números de 12 ou 13 dígitos, o sistema completa zeros à esquerda até chegar a 14 dígitos. Exemplo: `6127582000905` é tratado como `06.127.582/0009-05`.

A ordem de importação não importa: se a lista TDE vier primeiro, ela será usada na próxima importação do relatório; se o relatório já estiver aberto, a taxa é aplicada imediatamente. Quando não há correspondência para CNPJ + transportadora, permanece o TDE que veio no relatório original.

Na mesma página existe um cadastro manual com Nome/Razão social, CNPJ, Transportadora e Valor TDE. O cadastro manual tem prioridade sobre a lista importada para a mesma combinação CNPJ + transportadora. Ele pode ser removido; ao remover, a taxa do arquivo volta a valer, se existir. Importar uma lista TDE nova substitui apenas os dados vindos do arquivo e preserva os cadastros manuais.

Enquanto o nome é digitado no cadastro manual, o sistema procura sugestões tanto na lista TDE importada quanto nos destinatários do relatório atual. Clientes com o mesmo nome normalizado são agrupados na sugestão, que informa quantos CNPJs foram encontrados. Ao escolher o cliente, Nome/Razão social e todos esses CNPJs são preenchidos automaticamente; a transportadora e o valor continuam sendo escolhidos manualmente.

O campo `CNPJ(s)` também aceita vários números colados manualmente, separados por vírgula ou um por linha. Ao salvar, o sistema cria internamente uma combinação manual para cada CNPJ com o mesmo nome, transportadora e valor TDE, mantendo a prioridade sobre a lista importada. Na interface esses registros aparecem agrupados em um único cadastro com a quantidade de CNPJs; remover o grupo remove todas as combinações manuais dele e restaura as taxas do arquivo quando existirem.

#### Colunas importantes do relatório GMOBS

- `AJ - CT-e Parceiro`: número curto usado na bipagem quando a leitura possui menos de 44 dígitos.
- `AK - Chave CT-e Parceiro`: chave de acesso usada quando a bipagem possui exatamente 44 dígitos.
- `C - Documento`: número MDe usado no arquivo `MAEX ADICIONAL`.
- `AL - Volumes` e `AN - Peso`: quantidade e peso usados no arquivo `MAEX ADICIONAL`.
- `BA - Valor do Frete`: única fonte do total do registro e do fechamento.
- `BD - Valor Frete Parceiro`: fonte da coluna `Frete da Parceira` na exportação padrão.
- `BQ - Observação`: texto levado para a aba `OUTROS` nos registros CF.
- Os CNPJs e nomes de remetente, destinatário e redespacho são localizados pelo par de cabeçalhos `CNPJ ...` seguido de `Nome`, evitando ambiguidade entre as várias colunas chamadas `Nome`.

#### Histórico de documentos enviados ao faturamento

Na primeira página existe uma terceira importação chamada `Já enviados ao faturamento`. Ela aceita vários fechamentos antigos `.xls` ou `.xlsx` de uma vez e procura automaticamente as colunas `CTE`/`CT-E` e `NF`, mesmo quando o cabeçalho aparece depois das linhas institucionais.

A identificação segura usa `tipo de fechamento + transportadora + CTE`. A NF é preservada apenas para conferência; ela não é usada sozinha porque pode se repetir em parceiros diferentes. Fechamentos repetidos e cópias com sufixos como `(1)` ou `(2)` não duplicam os documentos dentro do mesmo tipo. Cada registro mantém a lista de arquivos em que foi encontrado.

A transportadora é reconhecida pelo nome do arquivo ou por uma indicação explícita no cabeçalho. Os arquivos cujo nome contém `Custos_extras_MVF` são tratados como adicionais da Argius. Arquivos cujo nome contém `Fechamento Adicional Maex` entram no escopo exclusivo `maex-additional`; eles não ocultam documentos do fechamento normal. O importador também reconhece os formatos históricos da Displan, Maex, TRD e Argius analisados nesta etapa.

O histórico mostra a quantidade de registros, quantos foram encontrados no relatório atual e a relação dos arquivos importados. Fontes do adicional aparecem como `Maex (somente adicional)`. O botão `Desfazer` de um arquivo adicional remove apenas o histórico adicional e nunca altera o normal; se o mesmo CTE também estiver presente em outro arquivo do mesmo tipo, ele continua marcado.

#### Relatórios de romaneio

A primeira página possui um quarto campo de importação para um ou vários relatórios de romaneio `.xls`, `.xlsx` ou `.csv`. O arquivo aprovado contém as colunas `FILIAL`, `ROMANEIO`, `TABELA`, `STATUS`, `DATA EMISSAO`, `PARCEIRA DE ENTREGA`, `CARTA FRETE`, `CPF`, `MOTORISTA`, `PLACA`, `TIPO VEICULO`, `ENGATE`, `FRETE`, `PESO`, `QTD. ENTREGAS`, `VOLUMES`, `EM ROTA`, `DOCUMENTOS`, `AJUDANTES` e `CONFERENTES`.

Os registros ficam em uma aba independente chamada `Romaneios`. A tela operacional agrupa as linhas por dia de emissão + motorista + número do romaneio, ignorando o horário. Linhas do mesmo romaneio que vieram separadas por cidade permanecem juntas, mas dois números de romaneio feitos pelo mesmo motorista no mesmo dia aparecem em painéis independentes. Ao bipar um documento de outro romaneio enquanto há marcações ainda não gravadas, o sistema avisa e mantém o usuário no romaneio atual até concluir a gravação. O painel mostra número do romaneio, dia, motorista, rotas agrupadas e editáveis, quantidade operacional de entregas, peso total, frete total das linhas e produção gravada. Frete total, peso, entregas importadas e volumes são somados linha a linha dentro do mesmo número de romaneio, porque ele pode aparecer quebrado por cidade e cada linha representa uma parte real da carga. A quantidade operacional vem dos documentos únicos extraídos da coluna `DOCUMENTOS`, somando notas manuais e coletas; a coluna `QTD. ENTREGAS` da planilha não deve comandar o total quando vier duplicada ou divergente. A tela não possui filtro separado de dia nem cartões gerais de totais. Há um único campo global para procurar motorista, romaneio, rota ou cliente e também para bipar MD-e, CT-e Parceiro ou NF. Um documento bipado como Entregue continua visível em verde-claro até a gravação e possui o botão `Desfazer`, que restaura o estado original. Volta, Retorno, Retido, Não seguiu e Motorista não trouxe ficam destacados em vermelho-claro para evidenciar a ocorrência. Os detalhes só são renderizados quando o usuário abre o painel, evitando lentidão com milhares de documentos.

Ao tentar gravar um Romaneio com documentos ainda sem situação, o alerta oferece `Gravar marcados e deixar restantes em aberto`. Nessa opção, somente as notas já marcadas são persistidas; as demais continuam abertas no mesmo Romaneio e podem ser bipadas e gravadas posteriormente.

A coluna `DOCUMENTOS` (S) é dividida por vírgula, ponto e vírgula ou quebra de linha. O prefixo define o vínculo com o relatório geral:

- `M-627822-1` significa MD-e `627822` e é comparado com o campo MDe/documento do relatório geral;
- `C-8160-1` significa CT-e `8160` e é comparado com o CTE do relatório geral;
- o sufixo final, como `-1`, não participa da comparação.

Cada referência aparece em verde quando foi localizada e em amarelo como `AGUARDANDO RELATÓRIO` quando ainda não existe no relatório geral. O vínculo do MD-e usa a coluna C (`Documento`). Os dados exibidos vêm das colunas R (`Nome` do remetente), V (`Nome` do destinatário) e W (`Cidade` do destinatário); a busca também aceita o CT-e Parceiro da AJ e a chave de 44 dígitos da AK. A base de consulta do romaneio preserva todos os status importados, inclusive `LT` e `RM`, mesmo que eles ainda não estejam liberados para o fechamento. Como o vínculo é recalculado a partir dos dois estados atuais, um documento pendente passa automaticamente para localizado quando aparecer em uma futura importação do relatório geral, sem precisar importar novamente o romaneio.

O frete de cada documento não é obtido dividindo o frete total da linha do romaneio quando há vínculo com o relatório geral. O sistema faz uma busca equivalente a PROCV no relatório geral: `M-...` procura o MD-e, `C-...` procura o CT-e e usa o `Valor do Frete` da coluna BA encontrado naquele registro. A produção individual é `BA × 87%`, correspondente ao desconto de 13%. Quando um romaneio já foi conferido como Entregue ou Retido, mas os documentos ainda não têm frete individual localizado pelo relatório geral, a produção gravada usa o frete total do romaneio importado, também com 13% de desconto, somando todos os romaneios do mesmo motorista no dia. A conferência também permite inserir NF manual com frete bruto; esse lançamento entra na produção como `frete bruto × 32% × 87%`.

Ao bipar ou digitar MD-e, CT-e Parceiro, chave da AK ou NF no campo global, o sistema localiza e abre automaticamente o painel diário vinculado. A própria primeira leitura já prepara o documento como Entregue, e as próximas leituras continuam localizando e marcando documentos. A lista também permite selecionar `Entregue`, `Volta`, `Retorno`, `Retido`, `Não seguiu` ou `Motorista não trouxe o documento`; Retorno exige motivo. A ticagem permite selecionar vários documentos e lançar a mesma situação em lote, mantendo confirmação sonora para ocorrências diferentes de Entregue. Nenhuma alteração comum do painel é definitiva antes do botão `Gravar conferência`. Depois de gravados, os documentos deixam a lista de pendências. No fechamento do agregado, Entregue soma nota e produção, Retorno soma somente a nota, e Volta/Não seguiu não somam nota nem produção. O valor total da produção considera somente situações já gravadas.

Na ticagem diária existe uma ação para marcar todos os documentos pendentes como `Entregue`, com confirmação obrigatória e alerta sonoro antes de preparar as marcações. Abaixo dos documentos há um campo de observação geral da conferência; essa observação é salva junto com a conferência do dia.

A contagem de pendentes diminui imediatamente quando um documento recebe uma situação na conferência, mesmo antes de gravar; documentos já coloridos/preparados não continuam contabilizados como pendentes. O Enter confirma a ação principal dos avisos, fecha mensagens de erro/informação e mantém o envio normal dos formulários e campos de bipagem.

Em `Romaneios > Romaneio completo`, a aplicação permite consultar romaneios já importados por motorista, data, número do romaneio, cidade ou documento. Essa visão mostra se cada documento está aberto ou já foi gravado como Entregue, Retido, Retorno, Volta ou Motorista não trouxe o documento, mostra o motivo do Retorno quando houver e permite `Desfazer` uma situação gravada para corrigir erro de conferência.

Para facilitar a conferência, um documento bipado ou com situação manual completa desaparece da lista visível assim que fica preparado; ele continua contado na faixa de alterações aguardando gravação. Retorno é a exceção: permanece visível até a gravação para permitir digitar e revisar o motivo obrigatório. Toda leitura válida toca um bipe de confirmação mais forte. Leituras inválidas, documentos não encontrados, ocorrências manuais e tentativas de gravar sem situação ou sem o motivo obrigatório tocam um alerta sonoro forte em estilo sirene. Se houver qualquer situação não gravada e o usuário tentar bipar um documento pertencente a outro painel diário, a leitura é bloqueada e aparece no centro da tela um alerta forte, com fundo escurecido, pedindo para usar `Gravar conferência` primeiro. Ao tentar gravar com qualquer documento aberto, o alerta informa quantos documentos continuam sem situação e oferece apenas `Voltar e conferir`; não existe gravação parcial. Antes da gravação final, outro alerta sonoro pergunta se houve coleta e permite informar a quantidade; essas coletas entram apenas na quantidade de documentos do fechamento do agregado.

Além de Entregue, Volta, Retorno e Retido, a conferência oferece `Motorista não trouxe o documento`. Volta, Retorno, Retido e essa nova situação exigem confirmação em um alerta central antes de serem preparadas. A falta fica persistida por documento e motorista, aparece como aviso nos painéis dos romaneios posteriores do mesmo motorista e, ao completar três dias corridos desde o dia do romaneio original, passa automaticamente a integrar o Relatório de Retidos até receber baixa. A falta não libera documentos `LT` ou `RM` para o fechamento.

Documentos que chegam do relatório geral com status `LT` ou `RM` ficam disponíveis para consulta no Romaneio, mas permanecem fora do fechamento enquanto não houver conferência gravada. Depois de `Gravar conferência`, Entregue/Bipado converte o documento em `ET`; Volta, Retorno e Retido convertem em `OC`. A data operacional passa a ser o dia do romaneio e o documento convertido fica liberado para o fechamento. Essa conversão também é reaplicada automaticamente quando o relatório geral for importado novamente, porque a situação gravada do Romaneio é persistente.

Os Retidos entram automaticamente numa visão separada chamada `Relatório de Retidos`. Quando um documento retido é lido no campo global da operação, ele recebe baixa imediata como Entregue e sai somente do relatório de Retidos. Dentro da própria visão de Retidos, o usuário ainda pode bipar ou selecionar várias baixas e precisa clicar em `Gravar baixas`. Em ambos os casos, a produção já contabilizada é mantida.

O relatório geral também pode ser o `Relat_Docs_Emitidos`. Quando a coluna `Tipo` indicar `CT-e`, a coluna `Documento` é tratada como CT-e, `Notas Fiscais/Serie` como NF e `Chave CT-e` como chave de acesso. Isso permite localizar documentos que não aparecem no relatório de minutas. Na bipagem dos romaneios, uma chave CT-e de 44 dígitos também extrai o número do CT-e embutido na chave e compara com referências `C-...` do romaneio, cobrindo clientes sem MD-e como Barueri e Agro Litoral.

Na bipagem dos Romaneios, a busca ocorre em cascata. Primeiro são comparados os identificadores diretos do documento; para uma chave CT-e de 44 dígitos, o sistema compara a chave completa e o número do CT-e extraído das posições oficiais da chave. Se ainda não houver correspondência, procura a chave no relatório geral e reaproveita os identificadores vinculados naquela mesma linha (MD-e, CT-e e NF) para localizar o documento do romaneio. Esse último recurso atende Barueri e outras operações sem MD-e. NFs e CT-es com série nos formatos `123456-1`, `123456 - 1`, `123456/1`, `123456 01` ou `123456 série 1` são normalizados para o número base `123456`; chaves completas de 44 dígitos são preservadas.

Nos Romaneios, confirmações mantêm o som crescente de sucesso. Erros, documentos não encontrados e situações que exigem atenção usam uma buzina curta, de aproximadamente 0,3 segundo, acompanhada do aviso visual.

Os romaneios são cumulativos: uma nova importação acrescenta as linhas novas ao conjunto que já estava salvo. Uma linha de romaneio só é ignorada quando todos os seus campos são idênticos aos de outra linha já salva ou selecionada, mesmo que a cópia esteja em outro arquivo. A mesma regra de linha inteira foi aplicada ao relatório geral dentro de cada importação: células isoladas podem se repetir normalmente; somente uma linha completamente igual é removida. O resumo informa quantas duplicatas completas foram descartadas.

No teste local com `Relat_Romaneio_Emitidos (7).xls`, o sistema reconheceu 592 linhas, agrupadas em 254 romaneios e 5.804 referências da coluna S. Depois de importar um relatório geral compatível, 4.914 referências foram localizadas e 890 permaneceram aguardando. Esses números servem apenas como validação local e os arquivos reais não pertencem ao Git.

### 2. Identificação das parceiras

Em `app/page.tsx`, há aliases para:

- Argius;
- Fitlog;
- Maex;
- Displan;
- TRD;
- D&Y;
- ARC, agrupado e exibido como D&Y;
- PAJUÇARA (também reconhece as grafias antigas Pajussara/Pajucara);
- Rio Vermelho.

Uma transportadora desconhecida recebe um identificador próprio baseado no nome recebido. Linhas sem nome de parceira aparecem como **Não identificado** e não podem ser exportadas até que essa situação seja tratada.

Os nomes SIMB, SIMBAX, STX, Tadex, Tadlog e Essessao são agrupados como **Tadex**. Todas as variações contendo TTJB são agrupadas como **TTJB**. Nomes contendo Maex ou Mardonio são agrupados como **Maex**. Na prévia de registros não identificados, o sistema mostra CNPJ do redespacho, nome/razão social recebido, remetentes, cidades e exemplos de documentos, permitindo atribuir o grupo a uma transportadora conhecida ou cadastrar uma nova antes da exportação. A nova transportadora fica salva com os registros no navegador e passa a aparecer nas opções seguintes.

O nome de parceiro **ARC** é tratado como um alias da **D&Y**. Registros novos ou já salvos com ARC usam o identificador interno `dy`, aparecem agrupados como D&Y e obedecem à mesma exigência de bipagem antes de entrar na prévia e na exportação.

A identificação manual altera todos os registros do mesmo grupo, priorizando o CNPJ do redespacho como chave. Se o CNPJ estiver ausente, usa o nome recebido e, por último, o remetente como pista de agrupamento.

### 3. Entregas e reentregas

O sistema considera um registro como reentrega quando:

- encontra o código `RE` no status, descrição, ocorrência, CTE ou nota; ou
- encontra CTE e nota repetidos para a mesma parceira durante a importação.

O resumo da importação mostra quantidade importada, reentregas, registros fora do fechamento e registros sem parceira.

### 4. Prévia do fechamento

A tela possui três menus principais:

1. **Importar**: seleção do relatório geral, TDE, históricos e romaneios.
2. **Romaneios**: reúne os submenus `Ticagem`, para a operação diária e Retidos, e `Fechamento`, para o relatório quinzenal dos motoristas.
3. **Fechamento parceiros**: reúne os submenus `Prévia` e `Exportar` do fechamento das transportadoras.

No submenu `Romaneios > Fechamento`, o período é livre e aceita data inicial e final. A lista mostra todos os motoristas com romaneio no intervalo, inclusive aqueles sem entregas gravadas, e permite selecionar um ou vários nomes. O fechamento considera somente documentos cuja situação `Entregue` já foi gravada; Volta, Retorno, Retido e `Motorista não trouxe o documento` permanecem no histórico operacional, mas não entram nas notas nem no frete entregue desse relatório. A exportação gera um PDF separado por motorista, em retrato, com recibo em meia folha de A4, linhas pontilhadas, faixas claras esverdeadas e cabeçalho no estilo do modelo validado. Cada linha diária mostra data, romaneios, cidades atendidas com observação na frente, quantidade de NFs únicas, notas manuais e coletas, além da produção gravada. Antes de exportar, o sistema pergunta se houve desconto; se houver, o valor fica destacado abaixo do conteúdo do PDF. Quando o desconto é parcelado, a parcela atual aparece no PDF e as parcelas seguintes ficam persistidas para os próximos fechamentos do mesmo motorista.

Na prévia são exibidos:

- quantidade de notas únicas;
- quantidade de CTEs/minutas únicas;
- quantidade de reentregas;
- valor total do fechamento.

Quando um período é informado, o fechamento normal aplica o intervalo às duas datas: emissão e entrega. Um documento emitido em 15/08 e entregue em 18/08 não aparece se a data final for 16/08. Registros comuns sem data de entrega também ficam fora enquanto houver filtro. As exceções `RE`, `CF` e `OUTROS` continuam elegíveis pela data de emissão, pois nesses casos o campo de entrega pode conter um código em vez de uma data. O MAEX ADICIONAL não usa essa regra de entrega: ele considera somente a emissão até a data final escolhida.

Antes de montar a lista normal de parceiras, o sistema retira os registros cujo par `transportadora + CTE` já consta no histórico normal de faturamento. Uma faixa informa quantos registros do período foram ocultados. O histórico do `MAEX ADICIONAL` não participa desse filtro: um documento faturado no adicional continua disponível para o fechamento normal quando a entrega ocorrer.

Argius e D&Y exigem conferência por bipagem do CT-e da parceira na prévia, nos totais e na exportação. A TRD considera por padrão os documentos elegíveis de todas as filiais identificadas como TRD, com ou sem bipagem. Leituras com exatamente 44 dígitos são procuradas na coluna `Chave CT-e Parceiro` (AK). Leituras menores são procuradas na coluna `CT-e Parceiro` (AJ). A marcação `OK` é feita na prévia e, no site publicado, fica salva no conjunto `scans` do banco central, permanecendo entre acessos, computadores e novas importações. Se um CT-e bipado ainda não existir no relatório, ele fica como `AGUARDANDO` e recebe `OK` automaticamente quando aparecer em uma importação futura da mesma parceira. Uma bipagem pode ser removida em caso de erro.

Nas demais parceiras, a parte superior da prévia possui a opção `Exportar apenas documentos bipados`, desligada por padrão. Desligada, a parceira continua mostrando e exportando todos os documentos, sem exigir leitura. Ligada, o mesmo painel de bipagem da Argius aparece e somente documentos com `OK` participam das quantidades, valores e exportação. A opção é temporária para o relatório atual, reinicia desligada ao importar ou restaurar outro relatório e não modifica a lista lateral de parceiras. As leituras confirmadas continuam persistidas normalmente no conjunto `scans`.

Além da leitura individual, o painel de bipagem permite importar um arquivo `.txt` com um CT-e por linha ou valores separados por vírgula. O sistema adiciona todas as leituras válidas ao histórico existente, sem apagar bipagens anteriores. CT-es encontrados recebem `OK`; os que ainda não apareceram no relatório ficam como `AGUARDANDO`, obedecendo à mesma regra de AJ/AK.

Logo abaixo, os documentos do período que continuam sem `OK` aparecem em uma lista de pendências com caixas de seleção. Marcar uma caixa confirma manualmente o CTE e o move para a lista de documentos com `OK`. Essa confirmação manual também é gravada em `gmobs-scanned-ctes-v1`, portanto participa do fechamento e permanece após recarregar ou reimportar no mesmo navegador.

As bipagens são separadas por identificador da parceira. O mesmo número bipado para Argius não libera automaticamente um documento da TRD ou D&Y. O valor salvo é a leitura normalizada e a data/hora ISO da bipagem. Ao reimportar, o sistema cruza novamente as leituras salvas com AJ e AK; por isso não se deve apagar `gmobs-scanned-ctes-v1`.

A aba principal `Capas` possui as seções independentes `Embarque`, `Capas`, `Coleta` e `Relatório`. As três operações permitem escolher qualquer transportadora, bipar NF, CT-e ou chave, revisar uma fila própria e gerar um PDF inspirado no protocolo da Argius. Somente a seção `Capas` possui também um campo para inserir um número de capa avulso informado pela parceira; esse número entra diretamente no PDF e na planilha do relatório, sem procurar uma capa antiga nem vincular notas automaticamente. Embarque e Coleta continuam aceitando somente documentos localizados no relatório geral. A bipagem feita nessa aba alimenta o mesmo histórico `scans` usado na prévia da parceira. Portanto, quando a opção `Pagar somente notas bipadas` estiver ligada na prévia, a soma e a exportação consideram conjuntamente o que foi bipado na própria prévia e em qualquer uma dessas capas. Cada documento gerado fica salvo junto ao estado `closing`, entra no backup completo e pode ser baixado novamente. As novas capas usam uma sequência global iniciada em `10000`, com os identificadores `E-` para Embarque, `CA-` para Capas e `CO-` para Coleta. O responsável vem obrigatoriamente da identificação feita na entrada do sistema, aparece no PDF e na planilha, e a marca da capa é `MVFLOG`. No Relatório, a busca aceita o número sequencial, o identificador completo ou um documento; os filtros reduzem a lista, mas o usuário precisa selecionar explicitamente uma ou mais capas antes de gerar a planilha correspondente.

Na bipagem de Capas, a localização é global sobre todas as linhas preservadas da importação, inclusive as que não entram no fechamento. Ela compara diretamente a chave completa em qualquer campo documental ou dentro da observação e também reconhece o número do CT-e extraído da chave, NF, MD-e e CT-e. A busca não depende da transportadora escolhida nem do operador conectado. A transportadora escolhida identifica somente o destino e o cabeçalho da capa. Para o fechamento mensal, a leitura também é registrada sob a parceira original do documento. Uma leitura aceita toca o som de confirmação; documento inválido ou não encontrado toca a buzina curta e mostra o motivo.

Se a mesma chave, CT-e ou nota for bipado novamente na capa em preparação, o item não é duplicado: o sistema limpa o campo, mostra o aviso de que já foi bipado e toca o alerta sonoro.

As notificações de bipagem são apenas visuais, não possuem botão de fechar, desaparecem automaticamente em menos de dois segundos e nunca consomem o Enter enviado pelo leitor. Assim, leituras rápidas continuam submetendo a próxima nota normalmente.

Embarque e Coleta aceitam também inclusão manual com NF, remetente, destinatário, volumes e peso. Capas salvas podem ser abertas para edição, atualizadas com novos itens e excluídas pelo histórico mediante confirmação. A duplicidade é bloqueada tanto no rascunho quanto contra capas já salvas; as exportações também eliminam repetições exatas antigas. A capa padrão pagina automaticamente a cada 72 itens, sem limite de páginas, e existe um PDF completo em paisagem com NF, CT-e, chave, remetente, destinatário, volumes, peso e cidade.

Quando a procura de Romaneios é bloqueada por uma ticagem ainda não gravada, o aviso oferece `Cancelar ticagem atual`, que descarta apenas as marcações provisórias e permite recomeçar sem recarregar a página.

A busca de Capas consulta tanto os documentos já elegíveis para o fechamento quanto a base completa preservada para consulta dos Romaneios. Isso permite localizar chaves que estão visíveis no sistema, mas cujo status ainda não foi liberado para entrar no fechamento.

Alguns arquivos `Relat_Docs_Emitidos` de MD-e informam o CT-e de redespacho em `Doc Redesp Parceiro` e colocam a chave CT-e somente no texto da `Observacao`, no formato `MDE DE REDESPACHO GERADO COM BASE NO DOCUMENTO: ... CHAVE: ...`. A importação reconhece essa coluna como CT-e e recupera a chave da observação quando o campo próprio estiver vazio. As buscas operacionais também extraem dinamicamente o documento e qualquer chave de 44 dígitos da observação, permitindo corrigir a consulta dos dados já carregados sem exigir nova importação.

Antes de entrar, o sistema exige o nome do operador acima dos campos de usuário e senha. O nome pode ser escolhido entre os já cadastrados ou digitado para criar um novo, fica salvo para reutilização e aparece no topo durante a sessão. O botão `Sair` fica sempre disponível no cabeçalho, inclusive no modo local. Capas guardam `generatedBy`, bipagens guardam data e `scannedBy`, e situações gravadas dos Romaneios guardam `savedBy`; registros antigos sem operador continuam compatíveis.

No modo local, `Sair` encerra somente a identificação do operador e mantém todos os relatórios, Romaneios, bipagens e demais estados carregados. Nunca limpar os estados operacionais ao trocar o nome local, pois os efeitos de persistência poderiam gravar um conjunto vazio no IndexedDB. No site publicado, o logout continua limpando apenas a cópia em memória depois de encerrar a sessão; os dados compartilhados permanecem no D1.

Registros `CF` são complementos de frete independentes, mesmo quando repetem NF, cliente e destino de uma linha ET, OLN ou RE. Eles permanecem fora de todo o fluxo de Romaneios e entram diretamente no fechamento da parceira pelo valor integral informado no relatório, apresentado como `Dedicado`, sem exigir bipagem e sem aplicação de desconto adicional.

Na prévia de cada parceira, logo abaixo do valor do fechamento, existe um painel temporário de auditoria calculado sobre exatamente as linhas que entram na soma e na exportação. Ele mostra quantidade e valor de entregas normais, reentregas, CF, TDE, TDA/TRT, dedicados fora de CF, frete da parceira, frete base, NFs, CTEs, peso, volumes e documentos excluídos por falta de bipagem. Um detalhamento expansível lista cada NF com CTE, status, destinatário, cidade e todos os componentes de valor.

#### Validação do fechamento recebido da Pajuçara

Na prévia da Pajuçara existe um campo para importar o fechamento enviado pela própria transportadora. O modelo reconhecido pode conter as abas `Extrato` e `MAPA SJC`; o sistema localiza automaticamente a aba e a linha que possuem as colunas `CTRC/SUBC` e `NF`, ignorando linhas de cabeçalho, separadores, totais e o bloco de estorno posterior ao resumo.

O número `CTRC/SUBC` deles não corresponde ao CTE que vem no relatório GMOBS. Por isso, a comparação usa a NF: remove zeros à esquerda e desconsidera a série que aparece depois do hífen no nosso relatório. Quando a mesma NF aparece mais de uma vez, cada ocorrência do arquivo recebido só pode confirmar uma ocorrência do nosso relatório; remetente é usado como apoio para escolher a correspondência correta.

A tela mostra quantos documentos existem no nosso relatório no período filtrado, quantos foram encontrados, quantos faltaram no fechamento deles e quantos existem somente no arquivo recebido. Os faltantes aparecem com CTE, NF, remetente, destinatário, cidade e valor. O botão `Baixar faltantes` gera um Excel com esses documentos, as datas, o `Total Comissão` e a soma final. O arquivo recebido é temporário e precisa ser importado novamente após recarregar a página.

#### Seleção do MAEX ADICIONAL

Na prévia da Maex existe uma lista dos documentos adicionais ainda em aberto até a data final escolhida, inclusive documentos sem data de entrega e documentos já faturados no fechamento normal. A interface mostra MDe, CTE, NF, remetente, destinatário e cidade. Embora a caixa apareça em cada documento, a escolha é salva por remetente para evitar repetir o trabalho em todas as quinzenas:

- usa primeiro o CNPJ normalizado do remetente como identificador permanente;
- quando não há CNPJ, usa o nome normalizado do remetente;
- ao marcar um documento, todos os documentos atuais do mesmo remetente ficam marcados;
- em uma importação futura, novos documentos desse remetente são marcados automaticamente;
- ao desmarcar, o remetente é removido da lista adicional e todos os seus documentos deixam de entrar nela.

A marcação fica em `gmobs-maex-additional-senders-v1` no desenvolvimento local e no conjunto `maex` do D1 publicado. No endereço publicado, ela é compartilhada entre todos os computadores autorizados.

Em todas as transportadoras, o total de cada registro e do fechamento é `Valor do Frete + TDE`. O frete base vem da coluna `Valor do Frete` (BA); para relatórios alternativos sem BA, usa a coluna de frete reconhecida. O sistema não adiciona separadamente Frete Valor, TDA, TRT ou outras taxas, e nunca exibe total abaixo de zero. A exportação da Argius divide esse total em dois arquivos conforme a exceção descrita abaixo.

Na exportação, a coluna `Data de Entrega` aparece depois de `Cidade`. Reentregas recebem o texto `REENTREGA`. Registros `CF` recebem o texto `OUTROS`; neles, somente o `Valor do Frete` (BA) é exibido em `Dedicado`, a coluna de frete da transportadora fica vazia e o TDE continua entrando apenas no `Total Comissão`. Quando existem registros `CF`, o arquivo também ganha uma aba `OUTROS` com seus dados, somente o valor BA na coluna `Valor do Frete` e o conteúdo da coluna `Observação` (BQ) do relatório original. A coluna `Frete da Parceira` usa o valor da coluna `Valor Frete Parceiro` (BD) do relatório. Ao selecionar várias transportadoras, o sistema gera um arquivo Excel separado para cada uma.

### 5. Exportação para Excel

O botão de exportação gera um arquivo chamado aproximadamente:

`Fechamento D&Y - 2ª Quinzena de agosto de 2026.xlsx`

Após gerar os arquivos, os CTEs são gravados automaticamente no histórico correspondente. O fechamento principal usa o escopo `normal`; o arquivo MAEX ADICIONAL usa `maex-additional`. Um escopo nunca bloqueia o outro, e a origem gerada pode ser desfeita na primeira página.

O período é definido como primeira quinzena para datas até o dia 15 e segunda quinzena após o dia 15. Cada parceira selecionada gera um arquivo separado. Em geral, o arquivo possui títulos, cabeçalho escuro, formatação monetária em reais, filtro, congelamento do cabeçalho e linha final de total em destaque amarelo.

No formato padrão, cada uma das cinco linhas iniciais do cabeçalho é mesclada individualmente de `A` até a última coluna da tabela.

O fechamento normal da Maex é a exceção institucional dentro desse formato. Ele usa sete linhas mescladas até a última coluna: `Empresa: GISE TRANSPORTES LTDA`, endereço da Rua Carlos Marcondes, CNPJ `53.823.705/0001-75` e IE `135.201.059.11`, dados bancários do Bradesco, período abreviado como `1° Quinzena de agosto / 26`, uma linha em branco e `Parceiro: MAEX`. O cabeçalho preto da tabela começa na linha 8 e os registros começam na linha 9. Essa alteração não afeta o arquivo `MAEX ADICIONAL`, que mantém seu layout próprio.

O cabeçalho da tabela padrão fica na linha 6 e possui 12 colunas: `Entrada`, `CTE`, `NF`, `Remetente`, `Destinatário`, `Cidade`, `Data de Entrega`, `TDE`, `Dedicado`, `TDA`, `Frete da Parceira` e `Total Comissão`. TDA e TRT representam o mesmo serviço, então a exportação mostra somente `TDA`: usa primeiro o valor de TDA e, quando ele estiver vazio ou zerado, reaproveita o valor de TRT, sem somar os dois. A linha final soma a coluna L. As cinco linhas institucionais são mescladas individualmente de A até L.

A Fitlog possui uma exceção apenas de formato. A aba principal `DadosExcel` mantém todos os registros e a coluna `TDE`, mas não possui a coluna `Dedicado`; por isso o cabeçalho vai de A até K e o total fica na coluna K. Não existe aba TDE separada. Em todas as transportadoras, inclusive a Fitlog, cada linha de `Total Comissão` é calculada como `Valor do Frete` (BA) + TDE, e a linha final soma esses totais.

A exportação da Argius é uma exceção e gera sempre dois arquivos separados, ambos em tabela direta, sem as cinco linhas institucionais, com cabeçalho preto, linhas alternadas claras e uma linha amarela de soma total no final.

O arquivo normal se chama aproximadamente `Fechamento Argius - 2ª Quinzena de agosto de 2026.xlsx`. Ele mantém `Entrada`, `CTE`, `NF`, `Remetente`, CNPJ do remetente, `Destinatário`, CNPJ do destinatário e `Cidade`, não mostra as colunas TDA, TDE e Dedicado e termina em `Total Comissão`. O valor líquido de cada linha é calculado como `Total Comissão original - TDA - TDE - Dedicado`, limitado a zero para nunca ficar negativo.

O segundo arquivo se chama aproximadamente `Fechamento Adicionais Argius - 2ª Quinzena de agosto de 2026.xlsx`. Ele inclui somente documentos que possuam ao menos um adicional, preserva os mesmos dados do cliente e mostra as colunas na ordem `TDA`, `TDE`, `Dedicado` e `Total Comissão`. Nesse arquivo, o total da linha é `TDA + TDE + Dedicado`. Para CF, o Dedicado continua usando o Valor do Frete (BA). A linha final soma todos os adicionais.

#### Arquivo MAEX ADICIONAL

Quando a Maex é selecionada para exportação, o fechamento normal usa somente sua própria elegibilidade e seu histórico. Se houver remetentes marcados entre os documentos adicionais ainda em aberto até a data final escolhida, o sistema gera um arquivo separado chamado aproximadamente `Fechamento Adicional Maex - 1 Quinzena de agosto de 2026.xlsx`. O adicional pode ser gerado mesmo quando não há documentos novos no fechamento normal.

O adicional segue o modelo fornecido pelo usuário:

- aba `TEMP_EXPORT`;
- linhas 1 a 7 mescladas individualmente de A até J;
- período no padrão `1° Quinzena de agosto / 26` ou `2° Quinzena ...`;
- aviso de adicional de móveis em faixa vermelha na linha 6;
- identificação `Parceiro: MAEX` na linha 7;
- cabeçalho preto na linha 8 com `EMISSÃO`, `Mde`, `CTE`, `NF`, `REMETENTE`, `DESTINATARIO`, `CIDADE`, `PESO`, `VOL` e `TAXA DE MOVEIS`;
- não possui coluna de entrega e usa apenas a data de emissão para o corte do fechamento adicional;
- taxa fixa de R$ 15 por documento;
- linha final amarela com fórmula de soma da coluna J;
- datas em `dd/mm/aaaa` e MDe/CTE mantidos como texto para evitar notação científica ou perda de zeros.

O arquivo adicional não possui mais a coluna `ENTREGA`. Ele não substitui nem altera os valores ou o histórico do fechamento normal da Maex. Quando esse documento receber data de entrega em uma importação futura, ele ainda poderá entrar no fechamento normal.

### 6. Persistência e limites

- `gmobs-closing-v3`: registros atualmente importados, identificações manuais e transportadoras cadastradas a partir desses registros. Fica no IndexedDB `gmobs-closing-storage`, cuja capacidade é adequada para relatórios grandes.
- `gmobs-general-import-info-v1`: metadados locais do último relatório geral, incluindo arquivo, quantidades e maior Data de Emissão da coluna F. No site publicado, o mesmo conteúdo fica dentro de `closing` no D1.
- `gmobs-scanned-ctes-v1`: bipagens da Argius, TRD e D&Y, encontradas ou aguardando.
- `gmobs-tde-rates-v1`: taxas TDE importadas, nome/resumo do último arquivo e cadastros manuais.
- `gmobs-maex-additional-senders-v1`: remetentes marcados para o adicional da Maex, identificados por CNPJ ou nome normalizado.
- `gmobs-billed-documents-v1`: histórico no IndexedDB dos documentos enviados, identificado por escopo (`normal` ou `maex-additional`) + transportadora + CTE e acompanhado dos arquivos de origem. Dados antigos são normalizados ao carregar; fontes chamadas `Fechamento Adicional Maex` migram automaticamente para o escopo adicional.
- `gmobs-romaneios-v1`: linhas importadas dos romaneios, arquivos de origem, resumo da última importação, situações gravadas dos documentos, nomes de rota editados, notas manuais de frete, observações, quantidades de coleta e descontos parcelados dos motoristas.
- O D1 guarda os seis conjuntos duráveis `closing`, `scans`, `tde`, `maex`, `billed` e `romaneios`. O cliente compacta cada conjunto com gzip antes do envio e a API divide a carga em blocos de até 1,5 MB, abaixo do limite de 2 MB por linha do D1.
- A tabela `cloud_state_chunks` usa a chave primária composta `(owner_id, state_key, chunk_index)`. No site publicado, todos os logins autorizados usam o proprietário lógico `shared:fechamentos-gmobs`, formando um banco operacional único para a equipe.
- `app/auth.ts` valida as credenciais recebidas contra `GMOBS_LOGIN_USER` e `GMOBS_LOGIN_PASSWORD`, configuradas na hospedagem. A sessão dura oito horas, é assinada com `GMOBS_SESSION_SECRET` e fica em cookie HttpOnly, Secure e SameSite Strict. Senha e segredo não pertencem ao código nem ao Git.
- A API aceita somente os seis conjuntos conhecidos, limita o tamanho recebido, usa comandos preparados e exige sessão válida fora do ambiente local.
- A sincronização acontece cerca de 600 milissegundos depois de uma alteração. Várias mudanças rápidas são agrupadas pelo atraso, e o processamento pesado de compactação ocorre no navegador para não consumir o limite reduzido de CPU do servidor gratuito.
- O site consulta as versões dos seis conjuntos a cada 60 segundos, ao voltar para a aba e ao receber foco. Quando detecta alteração feita por outro computador, recarrega apenas os conjuntos modificados.
- Se o banco não responder, a interface publicada bloqueia a operação e oferece nova tentativa. Ela não usa uma cópia local silenciosa, evitando que dois computadores trabalhem com estados divergentes.
- Ao abrir uma versão atualizada, um relatório que ainda esteja no antigo `localStorage` é migrado automaticamente para o IndexedDB. A cópia antiga só é removida após o novo salvamento ser concluído.
- Se o IndexedDB não estiver disponível, o sistema tenta o `localStorage` como alternativa. Se ambos recusarem a gravação, a tela não cai: o relatório permanece aberto na sessão e aparece um aviso para não recarregar antes de exportar.
- A correção foi validada com um relatório real de 7,8 MB contendo 18.116 registros elegíveis; somente os registros importados resultavam em aproximadamente 14,5 MB de dados serializados, acima da capacidade comum do `localStorage`.
- O histórico foi validado com 28 fechamentos antigos: todos foram reconhecidos, totalizando 9.525 linhas lidas e 6.114 documentos únicos depois de remover duplicatas. No relatório real de 18.116 registros, 6.183 linhas corresponderam a CTEs já faturados; a diferença para os CTEs únicos decorre de ocorrências repetidas/reentregas do mesmo documento.
- O fechamento recebido da Pajuçara e o resultado da comparação não são gravados no `localStorage`.
- Importar outra planilha substitui `gmobs-closing-v3`, mas não apaga `gmobs-scanned-ctes-v1`.
- Importar outra lista TDE substitui as taxas com origem no arquivo e preserva os registros manuais.
- A taxa manual prevalece sobre a taxa importada para o mesmo CNPJ + transportadora.
- Git guarda apenas o código. Nenhum dado operacional, credencial ou segredo é levado para outra máquina pelo repositório.
- Limpar os dados do navegador publicado encerra a sessão, mas não apaga o conteúdo central do D1.
- A tela Importar possui `Baixar backup completo` e `Restaurar backup`. O arquivo JSON inclui relatório geral, romaneios, bipagens, TDE, remetentes adicionais da Maex e histórico de faturamento.
- Como `127.0.0.1` e o endereço publicado são domínios diferentes, os dados antigos não atravessam automaticamente na primeira publicação. É necessário baixar o backup no site local e restaurá-lo uma vez no site publicado; depois todos os computadores autorizados passam a usar o mesmo banco.

## Estrutura importante

- `app/page.tsx`: tela principal, estado da aplicação, identificação de parceiras, filtros, prévia e comando de exportação.
- `app/excel.ts`: leitura das planilhas, reconhecimento de colunas, normalização e criação do Excel final.
- `app/storage.ts`: armazenamento de maior capacidade dos registros importados e migração segura do antigo `localStorage` para IndexedDB.
- `app/cloud-storage.ts`: compactação, leitura e gravação dos seis conjuntos persistentes na API do D1.
- `app/auth.ts` e `app/api/auth/`: validação do login, criação e encerramento da sessão assinada.
- `app/api/cloud-state/route.ts`: API protegida de leitura e gravação do estado compartilhado em blocos.
- `app/globals.css`: aparência responsiva da interface.
- `app/layout.tsx`: título e descrição da aplicação.
- `app/chatgpt-auth.ts`: arquivo legado de funções do starter; o fluxo ativo usa `app/auth.ts` e as rotas em `app/api/auth/`.
- `db/schema.ts`: tabela ativa `cloud_state_chunks` do Cloudflare D1; as migrações geradas ficam em `drizzle/`.
- `worker/index.ts`: entrada do Cloudflare Worker/vinext.
- `legacy/site/`: versão antiga do sistema, mantida para consulta; não deve ser alterada sem necessidade.
- `tests/rendered-html.test.mjs`: teste herdado do starter. Ele ainda verifica a tela inicial do template e provavelmente precisa ser substituído por testes do sistema GMOBS.
- `README.md`: ainda descreve principalmente o starter vinext e precisa ser atualizado para documentar o produto GMOBS.

## Tecnologias e requisitos

- Node.js `>= 22.13.0`;
- React 19;
- TypeScript;
- vinext/Vite;
- Cloudflare Workers/Sites;
- `xlsx-js-style` para importação e exportação;
- Cloudflare D1 com esquema e migração em Drizzle ORM.

## Como continuar em outra máquina

```powershell
git clone URL_DO_REPOSITORIO
cd fechamentoGmobs
npm install
npx vite --host
```

No Windows, prefira `npx vite --host`: os scripts `npm run dev/build/start` usam atribuição de variável no formato Unix e podem falhar no PowerShell. Para validar a compilação, use `npx vite build`.

Abrir no navegador o endereço informado pelo terminal. Para continuar no Codex, abrir a pasta clonada e pedir:

> Leia `AGENTS.md` e `CONTEXTO_DO_PROJETO.md` por completo, confira o estado atual do Git e preserve todas as regras de importação, cálculo, bipagem, identificação e exportação documentadas antes de alterar o projeto.

Antes de trabalhar, trazer a versão mais recente:

```powershell
git pull
```

Depois de terminar uma etapa:

```powershell
git add .
git commit -m "Descrição clara da alteração"
git push
```

### Checklist de continuidade para outro chat

1. Confirmar que os commits mais recentes foram enviados ao GitHub antes de trocar de computador.
2. Ler `AGENTS.md` e este documento integralmente.
3. Executar `git status` e não apagar alterações existentes.
4. Abrir `app/page.tsx`, `app/excel.ts` e `app/globals.css` antes de mudar regras.
5. Lembrar que a planilha real e as bipagens não vêm no clone do Git. No site publicado, basta entrar com as credenciais da equipe para acessar os dados compartilhados; o backup é necessário apenas para a migração inicial do antigo endereço local.
6. Para qualquer mudança financeira, confirmar que o total de todas as transportadoras continua sendo BA + TDE, sem somar TDA, TRT ou outras taxas, e validar separadamente a divisão especial dos valores nos dois arquivos da Argius.
7. Para qualquer mudança em TDE, validar a lista, CNPJ com zero à esquerda, taxa da transportadora correta, cadastro manual e persistência em `gmobs-tde-rates-v1`.
8. Para qualquer mudança de bipagem, validar leitor/digitação, TXT, caixas de seleção, AJ, AK, `AGUARDANDO`, `OK`, nova importação e persistência no D1 compartilhado.
9. Para qualquer mudança de exportação, validar separadamente formato padrão, CF/aba `OUTROS`, os dois arquivos da Argius, a exceção da Fitlog sem Dedicado e a lista de faltantes da Pajuçara.
10. Para qualquer mudança na Maex, validar o fechamento normal e o adicional separadamente, incluindo marcação por remetente, nova importação, taxa fixa de R$ 15 e layout A:J sem coluna de entrega.
11. Executar `npx vite build` antes de concluir.
12. Atualizar este documento ao mudar qualquer regra aprovada.
13. Antes de publicar a aba de romaneios, obter aprovação do usuário na prévia local.

## Pontos de atenção

- Não enviar arquivos `.env`, senhas, tokens ou dados confidenciais ao GitHub. O `.gitignore` já ignora `.env*`.
- O repositório contém `package-lock.json` e `pnpm-lock.yaml`. É melhor escolher apenas um gerenciador de pacotes futuramente; por enquanto, os comandos documentados usam npm.
- O commit inicial incluiu arquivos internos de `.pnpm-store` e `tsconfig.tsbuildinfo`; convém removê-los do controle de versão e adicioná-los ao `.gitignore` em uma limpeza futura.
- O sistema substitui os dados anteriores quando uma nova planilha é importada; ele não acumula importações.
- A substituição da planilha não apaga as bipagens, que ficam em outro conjunto persistente (`scans`).
- No endereço local, IndexedDB e `localStorage` continuam específicos daquele navegador. No endereço publicado, não são usados como fonte operacional: o D1 compartilhado carrega os dados depois do login. Para a primeira migração do endereço local, use o backup completo.
- O modelo PDF da Argius contém dados operacionais e não foi copiado para o repositório. A estrutura visual necessária está descrita neste documento e implementada em `buildArgiusSheet`.
- As regras financeiras e o formato final precisam ser validados com planilhas reais antes do uso definitivo.

## Próximas etapas sugeridas

1. Testar a importação com relatórios reais de diferentes formatos.
2. Conferir os cálculos e a planilha exportada com fechamentos já validados manualmente.
3. Corrigir aliases de colunas ou parceiras que não forem reconhecidos.
4. Manter o `README.md` alinhado com o produto GMOBS e com o endereço publicado.
5. Substituir o teste herdado do starter por testes da importação, cálculos e exportação.
6. Restaurar o primeiro backup no endereço publicado e conferir a recuperação em outro navegador/computador.
7. Limpar arquivos de cache que entraram no primeiro commit.
8. Acompanhar o consumo do plano gratuito e fazer backups periódicos do histórico operacional.
9. Depois da aprovação visual, publicar a aba de romaneios e validar o estado `romaneios` no D1 compartilhado.

## Decisão temporária sobre volume e desempenho

Em 06/10/2026, a prévia e a exportação da Fitlog passaram a eliminar repetições da entrega normal pela combinação CT-e/chave + NF. Reentregas (`RE`) e complementos de frete (`CF`) são eventos financeiros independentes e permanecem no fechamento mesmo quando repetem exatamente o CT-e e a NF da entrega original; somente uma repetição completa do mesmo evento é ignorada. Uma NF igual com CT-e diferente também continua válida. A proteção é exclusiva da Fitlog e não altera o fechamento das outras transportadoras. A carga inicial também recupera `RE` e `CF` elegíveis que versões anteriores haviam mantido apenas nas referências completas do relatório, sem apagar ou substituir os registros operacionais existentes. Importações futuras comparam a linha completa, em vez de descartar um evento novo apenas porque seu CT-e já existe.

A validação com o relatório real `Relat_MDe_Emitidos` do período de 16/09/2026 a 30/09/2026 confirmou, para a Fitlog, 11 linhas com status `RE` e 14 linhas com status `CF`. Esses dois grupos devem aparecer separadamente na auditoria e permanecer no arquivo exportado; o agrupamento de entregas normais não pode consumi-los.

Em 06/10/2026, o cálculo do romaneio foi corrigido em dois pontos. Relatórios cumulativos agora reconhecem uma linha já salva pelo dia, filial, número do romaneio e conjunto de documentos: o registro existente sempre vence, a reimportação repetida é ignorada e somente parcelas/documentos novos são acrescentados. Isso não substitui a linha anterior nem apaga a conferência já gravada. Para duplicidades históricas, a primeira parcela salva é contabilizada uma única vez; parcelas pertencentes a documentos diferentes continuam sendo somadas. A prévia do fechamento do motorista também passou a usar exatamente a mesma produção gravada exibida no romaneio, incluindo documentos gravados como Entregue ou Retido e as notas manuais. Retorno continua contando somente como nota, e Volta continua descontando somente a contagem de notas. A mudança não remove registros persistidos.

Em 25/09/2026, a conferência de romaneios passou a manter a situação por romaneio, data e documento, preservando o histórico anterior e permitindo que uma nota finalizada como Volta ou Retorno apareça novamente em um romaneio posterior para receber uma nova situação. A consulta completa mostra também o operador que gravou cada ticagem. A baixa do Relatório de Retidos passou a localizar o documento do romaneio correto antes de atualizar sua liberação no fechamento, sem apagar o registro histórico. O fechamento agregado ganhou a opção `Fechar por: Placa do veículo`, que reúne a produção do mesmo carro mesmo quando houve motoristas diferentes. O frete importado do romaneio não é mais duplicado quando o relatório repete exatamente o mesmo total em várias linhas do mesmo romaneio; parcelas com valores diferentes continuam somadas. A regra possui teste automatizado.

Na mesma atualização, a digitação dos dados de nova coleta, do valor inicial de dedicado e dos campos editáveis da prévia de fechamento deixou de atualizar toda a aplicação a cada tecla; os valores são lidos ao confirmar ou ao sair do campo. A observação da conferência do romaneio já seguia esse modelo isolado. D&Y, TRD e Argius continuam exigindo bipagem e compartilham as leituras feitas em Capas com o Fechamento de Parceiros; as demais parceiras só usam esse filtro quando `Pagar somente notas bipadas` é ativado. A exclusão individual de dedicado permanece disponível dentro de `Editar detalhes`, com confirmação. Essas alterações não criam tabelas, não restauram backups e não removem dados existentes no Neon.

Em 23/09/2026, o Relatório de Retidos passou a mostrar `Gravar baixas` como botão flutuante no canto inferior direito assim que ao menos um documento é selecionado. O botão acompanha a quantidade selecionada e desaparece depois da gravação ou quando a seleção é desfeita, evitando percorrer uma lista grande até o final. A alteração é somente de interface e não modifica o esquema nem os dados existentes no Neon.

Em 23/09/2026, a proteção de concorrência foi ajustada porque a primeira implementação trocava toda a interface pela tela de banco indisponível quando duas pessoas gravavam o mesmo conjunto. Agora o conflito é reconciliado automaticamente em três vias: usa a versão originalmente carregada para identificar somente o que mudou localmente e remotamente, preserva inclusões independentes e respeita exclusões locais, grava o resultado combinado sobre a versão mais recente e atualiza a tela com esse resultado. Falhas reais de rede durante uma gravação não desmontam mais a tela nem escondem o trabalho: aparece apenas uma faixa de sincronização pendente com opção de tentar novamente. A tela bloqueante permanece somente quando o carregamento inicial do banco falha, pois nesse caso não existe uma base segura para trabalhar. A reconciliação roda apenas quando há conflito, portanto não acrescenta processamento ao uso normal nem desfaz as otimizações de navegação e pesquisa.

Em 22/09/2026, foi identificada uma disputa entre usuários simultâneos no armazenamento Neon: a versão anterior enviava o conjunto inteiro de cada estado e aceitava a última gravação mesmo quando outro navegador já havia atualizado o mesmo conjunto. A nova versão passa a exigir a versão que o navegador leu antes de confirmar a gravação no banco; se ela divergir, o banco mantém os dados existentes e o navegador mostra erro, sem substituir a alteração de outra pessoa. Nessa tela de erro há opção de baixar uma cópia do trabalho pendente antes de recarregar ou tentar novamente. Gravações consecutivas do mesmo navegador são enfileiradas por conjunto. A verificação periódica das seis versões passa a usar uma consulta conjunta, reduzindo chamadas ao servidor. Isso protege contra perda por sobrescrita e reduz parte da carga simultânea, mas não transforma os conjuntos grandes em registros individuais: conflitos entre dois operadores editando o mesmo conjunto ainda exigem reconciliação manual, e os tempos de gravação com vários usuários autenticados precisam ser medidos antes de afirmar que a lentidão acabou. Nenhum esquema nem dado existente é alterado por esta etapa.

Em 21/09/2026, foi preparada, ainda sem publicação, uma correção adicional para Capas e Dedicados. A duplicidade de Capas passa a comparar CT-e/chave antes de NF: NFs iguais com CT-es diferentes são permitidas; o mesmo CT-e permanece bloqueado. Uma leitura deixa de incluir repetidamente linhas de referência equivalentes, e a seleção da parceira reduz ambiguidades de NF. A geração da capa registra o item antes de carregar o módulo de PDF e informa separadamente se o download falhar; a confirmação definitiva continua sendo o estado de salvamento no banco. Os campos textuais e observação de Dedicados deixam de recalcular a tela a cada tecla e há exclusão individual com confirmação. A marca d'água do nome da parceira nos PDFs de embarque, capas e coleta ficou mais visível. A compilação e o teste de backup/migração passaram; o lint mantém erros preexistentes. Falta validar o fluxo com dados reais, gerar e conferir backup atual da produção e só então publicar. Os backups existentes e o site antigo não foram alterados.

Em 22/09/2026, testes na versão local confirmaram que uma capa manual permanece no histórico após recarregar, NF igual com CT-es diferentes gera dois itens, e o mesmo CT-e é bloqueado. Um PDF de embarque foi renderizado e a marca d'água ficou legível. Uma restauração local de cópia com 14.503 entradas e 695 romaneios revelou que o `localStorage` não comportava todo o conjunto de romaneios: eles apareciam na sessão, mas sumiam ao recarregar. O estado local de romaneios foi movido para o IndexedDB existente, com migração conservadora do formato anterior e aviso explícito em caso de falha; uma restauração sintética foi confirmada após recarregar. O site hospedado usa Neon, não esse armazenamento local. Antes da publicação, foi criado no Neon um snapshot manual da branch `production` em 22/09/2026 07:32:28 UTC, sem expiração; os seis conjuntos (`billed`, `closing`, `maex`, `romaneios`, `scans`, `tde`) estavam presentes em consulta somente de leitura. O site antigo e os arquivos de backup anteriores permanecem intactos.

Em 21/09/2026, após o operador confirmar que a versão anterior ainda travava na abertura, navegação e romaneios, foi iniciada uma correção mais ampla na branch de migração. A montagem dos documentos de cada romaneio passou a usar índices por chave em vez de procurar repetidamente na lista acumulada; o vínculo com o relatório reutiliza resultados ordenados para a mesma referência e data. Os índices de busca dos romaneios são reutilizados entre pesquisas enquanto os dados não mudarem. A lista de Retidos deixou de percorrer todos os documentos para cada registro, e os agrupamentos de faltas e não identificados deixaram de copiar arrays a cada inclusão. O fechamento dos motoristas e a comparação da Pajuçara são calculados somente quando as respectivas telas estão abertas. A serialização, compactação e leitura dos estados da nuvem agora podem ocorrer em um Web Worker, com fallback para o processamento anterior em navegadores incompatíveis, para manter a interface responsiva durante operações grandes. As bibliotecas pesadas de planilha/PDF passaram a ser carregadas somente ao importar ou exportar; as funções pequenas de normalização/cálculo permanecem no carregamento inicial. A compilação e os testes de migração/período/normalização passaram. O commit `aa7cd2c` foi enviado ao GitHub e a prévia `https://fechamento-gmobs-3ck5rp2qt-gmobs.vercel.app/` ficou Ready, sem erros de console na tela de login. A produção ainda não foi promovida: falta validar com dados reais autenticados os tempos de abertura, mudança de menu, pesquisa, digitação e gravação. O armazenamento de conjuntos inteiros no Neon permanece uma limitação arquitetural para a duração da gravação, embora o trabalho pesado de codificação saia da linha principal da interface. Nenhum dado, backup, esquema ou site antigo é alterado por esta correção.

Em 20/09/2026, a etapa seguinte de desempenho (`10bb896`) foi promovida manualmente à produção da Vercel no deployment `FejUUXQUFq5p2SfB9zmMKF8KfVTK`, com status Ready. As buscas de conferência e consulta de romaneios, Retidos, capas, coletas, dedicados e adicionais passaram a exigir confirmação por botão `Pesquisar` ou Enter; digitar sozinho não filtra as listas nem reconstrói a tela. A conferência de romaneios mantém a ação separada `Localizar / marcar Entregue` para bipagem. A lista inicial passou de 40 para 15 romaneios por vez, e os índices de texto das duas consultas de romaneio só são criados quando existe uma pesquisa aplicada. O `content-visibility: auto` foi retirado dos cartões de romaneio por poder deixar cartões visíveis em branco durante travamentos de pintura. A prévia de fechamento monta a tabela nota a nota somente quando expandida e mostra 100 linhas por vez, sem limitar os totais ou a exportação; as listas de bipagem mostram 50 itens por vez. O botão `Gravar conferência` agora fica fixo no canto inferior direito somente enquanto um romaneio aberto tiver situações preparadas; ao fechar o painel ou gravar, desaparece. Essas medidas reduzem trabalho desnecessário de interface, mas ainda falta medir com usuário autenticado o carregamento inicial e a troca entre todas as guias; o estado inteiro do romaneio continua sendo sincronizado após alterações.

Em 20/09/2026, a correção `5170887` foi publicada na produção da Vercel para reduzir travamentos na digitação e na consulta de romaneios. A observação diária usa um campo isolado e só atualiza o estado geral ao sair dele; o botão de gravar também lê diretamente o texto atual. A consulta de romaneio completo espera uma pausa de 350 ms na digitação, e os textos pesquisáveis são indexados quando os dados mudam, não a cada tecla. O envio do estado em blocos passou a transmitir até quatro blocos em paralelo antes de confirmar a gravação. A compilação Next.js passou; o teste herdado do starter não é aplicável à versão Next.js. Falta validar com usuário autenticado e volume real se a digitação e o tempo até “Dados salvos no banco” melhoraram o suficiente. A arquitetura ainda envia o conjunto inteiro de romaneios em cada alteração; uma futura evolução por registros individuais continua recomendada se a gravação permanecer lenta.

Em 7 de setembro de 2026, ficou decidido manter a arquitetura atual durante um mês de teste operacional das Capas e dos demais módulos. Não migrar o armazenamento antes dessa avaliação sem nova solicitação do usuário.

Ao final do teste, revisar a velocidade de importação, abertura, bipagem, salvamento e geração de relatórios. Se houver lentidão, a prioridade é reorganizar o D1 para salvar cada nota, CT-e, capa e romaneio como registro individual; criar índices por NF, CT-e, chave, data, transportadora e romaneio; consultar somente o período necessário; paginar listas grandes; evitar reenviar todo o histórico a cada alteração; e permitir arquivamento por competência. A hospedagem atual na Cloudflare pode ser mantida nessa reorganização. PostgreSQL, como Supabase ou Neon, fica somente como alternativa futura para um volume ou uma quantidade de usuários muito maior. Antes de qualquer migração, gerar e validar um backup completo do estado atual.

Em 16 de setembro de 2026, após lentidão geral no site publicado, o salvamento em nuvem passou a aguardar uma pequena folga do navegador antes de serializar/enviar estados grandes (`closing`, `romaneios` e `billed`), a fila marca alteração local assim que o estado muda para impedir refresh remoto no meio de uma gravação pendente, e o refresh compartilhado espera alguns segundos quando há interação recente do usuário. O login foi separado do componente principal e os campos de bipagem de fechamento/capas deixaram de atualizar React a cada caractere, processando somente no envio.

Na mesma data, os campos de motivo de Retorno, nota manual de romaneio, frete bruto manual e quantidade de coleta do alerta antes de gravar passaram a ser lidos somente no momento da ação, evitando recálculo da tela de romaneios a cada caractere digitado.

## Ajustes operacionais de coletas e capas (16/09/2026)

- A guia Coletas mantém solicitações em aberto no painel. Na baixa, o operador escolhe `Coleta realizada`, `Volta` ou `Cancelamento`. As três opções encerram o registro e o enviam ao relatório; volta e cancelamento aparecem com destaque de ocorrência. Data da baixa é obrigatória; motorista aparece e é obrigatório somente para coleta realizada. Uma observação pode ser registrada na ocorrência. Registros antigos sem esse novo campo continuam aparecendo como `Realizada`.
- A navegação principal passou da faixa superior para uma lateral esquerda em telas largas. Em telas estreitas, ela vira uma faixa horizontal rolável para não comprimir o conteúdo.
- Na guia Capas, a escolha do tipo de operação e da parceira é obrigatória antes da bipagem. Ao finalizar uma capa, a caixa de escolha abre novamente antes de iniciar outra. Os atalhos de tipo e parceira ficam numa faixa horizontal acima da bipagem e reabrem a confirmação em vez de mudar o contexto silenciosamente. O relatório continua acessível sem criar uma capa. O botão de gerar/salvar fica fixo no canto inferior direito durante a preparação.
- Essas alterações não mudam o formato do banco: os campos de situação e observação da coleta são opcionais no registro já salvo em `closing`, preservando o histórico existente.
- A escolha inicial de Capas oferece `Relatório` no mesmo padrão visual dos controles do sistema.
- Na importação geral, uma linha nova com a mesma chave/CT-e de uma nota anterior continua fora das cobranças duplicadas, mas sua linha completa é guardada como referência do romaneio. Assim, reentregas, voltas e retornos que saem em um novo romaneio podem ser associados ao relatório e localizados pela NF, CT-e ou chave. As referências são preferidas pela proximidade da data de emissão do romaneio. Linhas que já haviam sido descartadas por versões anteriores precisam ser reimportadas para voltar à base de consulta; a reimportação não apaga os registros já salvos.

## Regra de manutenção deste documento

Atualize este arquivo sempre que houver uma decisão relevante, mudança de regra de negócio, nova funcionalidade, alteração de arquitetura ou novo próximo passo. Não registre senhas, tokens, dados de clientes ou informações confidenciais.
# Atualização de retidos e sincronização — 11/10/2026

- A busca da lista de Retidos aceita NF, CT-e, MD-e/minuta e chave de acesso; localizar apenas seleciona o documento, e a baixa só ocorre ao gravar.
- Se a busca localizar um documento já baixado, informa a data, a hora, o operador, o motorista e o romaneio da baixa registrada no histórico.
- Os retidos são exibidos em grupos por motorista e mantêm o botão flutuante de gravação.
- Os grupos de retidos começam recolhidos; podem ser abertos pelo cabeçalho e são abertos automaticamente quando uma busca localiza um documento daquele motorista.
- Ao bipar um retido na Ticagem, o sistema pede confirmação antes de gravá-lo como Entregue.
- Ao bipar um documento retido em Capas, a baixa do retido é vinculada automaticamente.
- Foi criado histórico persistente de lançamentos e baixas de retidos, com exportação em Excel.
- A atualização automática entre computadores passou de 5 para 60 segundos, continua ocorrendo ao voltar para a janela e é adiada enquanto o usuário está operando.
- Ao tentar fechar/recarregar a página durante uma gravação pendente ou com falha, o navegador avisa antes de sair.

# Romaneio manual e identificação segura de capas — 18/10/2026

- A busca de Retidos limpa e devolve o foco ao campo depois de toda tentativa, inclusive quando não encontra o documento, para permitir a próxima bipagem imediatamente.
- A guia Romaneios ganhou `Romaneio manual`: o operador escolhe um motorista existente, bipa NF, CT-e, MD-e/minuta ou chave e grava uma lista própria. O histórico manual fica em `romaneio-ops` e pode ser impresso novamente.
- Ao gravar um romaneio manual, ele também cria sua entrada operacional em `romaneio-data` e grava todos os documentos diretamente como `Entregue`, com operador e horário; não exige nova ticagem. Cidade e rota são reunidas automaticamente das cidades dos documentos localizados nos relatórios, sem digitação manual.
- O PDF do romaneio manual usa A4 horizontal, cabeçalho de motorista/CPF/placa/rota, tabela de documentos, totais e campos de assinatura, seguindo a organização visual do modelo operacional fornecido em 18/10/2026.
- Em Capas, a minuta passou a ser a identidade prioritária para distinguir documentos com NF ou CT-e iguais. Uma busca curta que encontra mais de uma minuta não escolhe silenciosamente: informa as minutas e exige a leitura da minuta ou da chave completa.
- Os itens recém-bipados ou incluídos manualmente aparecem no topo da prévia da capa. Inclusões manuais recebem `*` nos campos CT-e/NF do PDF.
- Nenhum registro existente é regravado, removido ou migrado por essas mudanças; os novos romaneios manuais usam um campo opcional e retrocompatível.
- Em 19/10/2026, o romaneio manual ganhou data operacional escolhida pelo usuário e numeração sequencial `RM-1000`, `RM-1001` e assim por diante. A data escolhida define a posição do romaneio nas consultas e nos fechamentos. Na prévia do fechamento de agregados, dias adicionados manualmente agora são misturados aos dias automáticos e ordenados cronologicamente, em vez de permanecerem no final.
- Romaneios que possuem ao menos um documento Retido são destacados em azul-claro no relatório, com a indicação `Possui retido` e a quantidade. Essa informação também acompanha o dia consolidado na prévia do fechamento de motorista/veículo: o dia fica azul e identificado, mas não é retirado automaticamente, permitindo que o operador confira e use `Excluir dia` quando a diária não for devida.
- No relatório de romaneios, `Situação` continua sendo um campo independente (`Em aberto` ou `Conferido`). A informação de retenção aparece em uma nova coluna `Retidos`, sem substituir a situação operacional do romaneio.
- No PDF do fechamento de agregados, o campo `PAGAR:` permanece vazio para cálculo e preenchimento manual. O total da produção e os descontos informativos continuam sendo exibidos nos demais campos, sem alterar dados nem cálculos internos.
- O fechamento de todas as parceiras passou a eliminar repetições comuns da mesma combinação de chave/CT-e e NF antes da prévia, dos totais e da exportação. A proteção antes existia somente para a Fitlog, permitindo duplicidades na Displan e nas demais. Reentregas (`RE`), complementos de frete (`CF`) e adicionais manuais (`AD-*`) continuam como eventos separados e não são removidos.
- Em 21/10/2026, a lista de Retidos passou a resolver os dados atuais pela chave completa `romaneio + documento`, com alternativa segura por identificadores, data e número do romaneio. Antes ela consultava a chave composta no índice simples do documento e por isso algumas linhas exibiam `Aguardando relatório geral` e `Sem frete`, embora o relatório de romaneios estivesse correto. A linha de Retidos agora também mostra NF, CT-e e transportadora, reutilizando os dados já carregados sem nova consulta ao banco.
- Em 22/10/2026, os textos principais e complementares da lista de Retidos foram ampliados para facilitar a leitura de NF, CT-e, transportadora, remetente e destinatário. O PDF de fechamento de agregados também recebeu fontes maiores no cabeçalho, nas colunas, nos valores e nos totais, com linhas ligeiramente mais altas para preservar o alinhamento na impressão.
- Na lista de Retidos, frete e produção deixaram de ser exibidos. A parceira ocupa essa coluna; remetente aparece na linha superior e destinatário/cidade na inferior, ambos com peso visual reforçado.

# Ajustes de Capas, romaneio manual e diárias — 28/10/2026

- A validação de Capas ignora minutas canceladas ou sem baixa ao decidir se uma NF possui conflito. Quando duas minutas compartilham a NF e somente uma está elegível como ET, RE ou CF, o sistema inclui apenas a elegível; ambiguidades entre duas minutas elegíveis continuam bloqueadas por segurança.
- Os índices de busca de Capas só são montados enquanto a tela correspondente está aberta. A consulta do relatório também deixa de percorrer documentos quando o campo está vazio, reduzindo trabalho ao apagar uma pesquisa e ao navegar por outras abas.
- O romaneio manual permite cadastrar e selecionar um motorista novo com nome, CPF e placa. Depois da primeira gravação, o motorista continua disponível pelo histórico manual.
- Dentro do fechamento de agregados foi adicionada a visão `Relatório de diárias`: filtra por período e motorista, mostra data, cidades e quantidade de documentos, permite informar o valor pago em cada diária e gera PDF com total das diárias e descontos já vinculados ao motorista.
- A quantidade de notas no fechamento deixou de subtrair `Volta` duas vezes. Como as voltas já não entram no conjunto de notas entregues/retorno, a contagem agora preserva somente o total efetivamente elegível.
- Essas alterações não removem, migram nem regravam dados existentes no banco.
- No relatório de Capas, a lista é ordenada pela data e hora de criação mais recente, com o número sequencial como desempate. Assim, uma capa recém-gerada aparece sempre no topo, mesmo quando o banco devolve os registros em outra ordem.
- No fechamento agregado, `Retido` soma um documento e também soma sua produção/frete. A identificação visual `Possui retido` continua no dia para permitir conferência e exclusão manual da diária quando necessário. `Retorno` soma somente documento, e `Volta` não soma documento nem produção.
- Os seletores `Fechamento agregado` e `Relatório de diárias` usam o mesmo componente visual das abas internas de Romaneios, preservando espaçamento, cores, bordas e estado ativo do restante do sistema.

# Estabilidade da sincronização simultânea — 29/10/2026

- Foi removido um bloqueio exclusivo da tabela temporária de envios que era executado em toda leitura de versão e em cada parte de uma gravação. Com vários computadores, esse bloqueio fazia operadores aguardarem uns pelos outros e podia provocar lentidão, indisponibilidade e falhas de gravação.
- A limpeza continua existindo, mas atua somente sobre partes temporárias abandonadas, sem `TRUNCATE` periódico nem bloqueio exclusivo, e no máximo uma vez por minuto por instância. Os registros oficiais em `cloud_state_records` não são removidos nem regravados por essa limpeza.
- `Tentar sincronizar` deixou de reenviar os oito conjuntos do sistema. Agora reenvia somente os conjuntos que realmente falharam, preserva os que já foram gravados e usa a reconciliação com a versão mais recente para não substituir silenciosamente o trabalho de outro computador.
- A mudança é compatível com o formato atual do banco e não exige restauração, migração ou interrupção da operação.

# Novas ocorrências da ticagem — 03/11/2026

- A Ticagem passou a oferecer `Carro quebrou (OC)`. A ocorrência segue exatamente a regra da Volta: fica registrada, mas não soma documento nem produção no fechamento.
- Também foi incluído `Retido por falta de volume (OC)`. Ele permanece no Relatório de Retidos e mantém a mesma regra financeira do Retido, somando documento e produção/frete.
- O Retido por falta de volume aparece em azul, com o aviso `Falta de volume · não atribuída ao motorista`, para distingui-lo dos retidos de responsabilidade operacional do motorista.
- Os dois campos são opcionais e retrocompatíveis; nenhum registro antigo é alterado ou migrado.

# Primeira etapa de estabilidade e desempenho — 08/11/2026

- Alterações sucessivas no mesmo conjunto durante uma gravação deixam de formar uma fila de cópias completas intermediárias. O navegador preserva o estado local mais recente e, assim que a gravação atual termina, envia uma única versão consolidada com todas as alterações feitas naquele intervalo.
- A consolidação não aplica a regra de “último computador vence”. Quando existe conflito com outro computador, a reconciliação continua preservando alterações distintas. Se uma nova mudança local ocorrer durante essa reconciliação, ela é combinada com o resultado remoto antes do próximo envio.
- A consulta automática de versões agora é de execução única: os eventos de foco, visibilidade e temporizador não podem abrir consultas simultâneas. Quando outro evento acontece durante a consulta, fica no máximo uma nova verificação pendente.
- Uma falha temporária apenas na atualização automática não bloqueia mais a tela nem marca o banco inteiro como indisponível. A aplicação mantém os dados já carregados e tenta novamente no próximo ciclo. Falhas reais de gravação continuam sendo exibidas e mantêm a proteção contra saída da página.
- Esta etapa não cria tabelas, não migra, não remove e não regrava o histórico existente. A futura separação por registros permanece como segunda etapa, condicionada a backup e validação paralela.

# Segunda etapa — preparação e cópia de segurança — 08/11/2026

- O backup completo baixado da produção foi validado antes de qualquer mudança no banco. Arquivo: `Backup Fechamentos GMOBS - 08-11-2026.json`, exportado em `2026-11-08T19:30:44.245Z`, com SHA-256 `7E38F0CA8E9D802ADCE0DD00B2CE797955B48D59B62D4BB9BBD0DD4F59765636`.
- Foi criada uma segunda cópia verificada em `backups-segunda-etapa`, com o mesmo tamanho e a mesma assinatura. O backup contém Capas, geradores de Capas, fechamentos, faturamento, coletas, dedicados, parceiros, TDE, romaneios, ticagem/status, retidos, romaneios manuais, ajustes e dados financeiros.
- A validação encontrou 64.716 entregas atuais, 98.568 entregas de referência, 591 Capas, 61 faturas, 315 coletas, 21.029 registros de parceiros, 5.090 faturados, 4.462 romaneios, 24.632 situações de documentos e 766 eventos no histórico de Retidos, sem identidades ausentes ou repetidas nos conjuntos principais.
- O preparador `scripts/migrate-backup-to-items.mjs` divide o backup em registros individuais dentro de uma estrutura paralela. Ele não altera nem remove `cloud_state_records`, que continua sendo a fonte oficial e a opção de retorno.
- A simulação local separou 226.200 itens em oito conjuntos e calculou totais e assinaturas independentes para validação. A aplicação no Neon cria primeiro um snapshot com estado `preparing`, compara contagem e assinatura no próprio banco e somente então o marca como `complete`; snapshots incompletos não podem ser ativados.
- A leitura e a gravação do site ainda não foram mudadas nesta preparação. A troca só poderá ocorrer depois de a cópia paralela no Neon ser preenchida e comparada integralmente.
- A cópia paralela foi efetivamente carregada no Neon em `cloud_state_item_snapshots_v2` e `cloud_state_items_v2`. As chaves e os conteúdos são preservados em codificação reversível para aceitar inclusive separadores `NUL` usados internamente em alguns geradores de Capas, que não são aceitos diretamente pelo tipo JSONB do PostgreSQL.
- Os oito snapshots foram marcados como `complete` somente após a conferência no banco: `closing-data` 163.285, `closing-ops` 1.045, `scans` 21.029, `tde` 4.556, `maex` 22, `billed` 5.090, `romaneio-data` 4.463 e `romaneio-ops` 26.710 itens; total de 226.200.
- Uma segunda leitura independente confirmou novamente os oito totais e checksums do backup. A estrutura original permanece com 10 conjuntos ativos em `cloud_state_records` e segue como única fonte do site nesta fase; nenhum código de leitura ou gravação da produção foi trocado ainda.
- Tentativas preparatórias incompletas permanecem com estado `preparing` e não podem ser usadas. Elas não alteram a estrutura oficial nem os snapshots v2 completos.

# Teste de gravação dupla — 08/11/2026

- O período de validação usa `cloud_state_records` como fonte oficial e `cloud_state_shadow_records` como espelho. A tabela de espelho é preenchida inicialmente a partir dos 10 conjuntos oficiais sem remover ou alterar a origem.
- Cada confirmação de gravação usa uma única instrução atômica no Neon: primeiro aplica a proteção de versão no conjunto oficial e, somente se ela for aceita, grava exatamente a mesma versão, codificação, conteúdo e horário no espelho. A resposta de sucesso só existe quando ambos foram confirmados.
- A cópia para o espelho ocorre dentro do Neon e não reenvia o conteúdo pelo navegador, evitando dobrar a transferência da Vercel ou travar a tela. Conflitos entre computadores continuam usando a reconciliação existente antes da confirmação dupla.
- A consulta autenticada `?mirror=1` compara versão, codificação e conteúdo integral dos dois lados, conjunto por conjunto. Durante este teste, a estrutura individual v2 permanece inativa e a leitura do site não foi trocada.

# Encerramento da gravação dupla e reforço da fila — 17/11/2026

- O período de validação do espelho foi encerrado. Novas alterações voltam a ser gravadas somente em `cloud_state_records`, que permanece como fonte oficial. `cloud_state_shadow_records` não é apagada nem modificada e continua disponível como fotografia final do teste para a análise posterior.
- A inicialização das funções deixou de criar, preencher ou percorrer a tabela de espelho. Ela garante somente a tabela temporária de partes de envio, eliminando leituras e comparações de conteúdos grandes em novas instâncias da Vercel.
- Se uma gravação falhar depois das tentativas imediatas de rede, a versão local mais recente permanece pendente. O navegador tenta novamente em segundo plano com espera progressiva de 5 a 60 segundos, sem formar várias cópias intermediárias e sem substituir silenciosamente alterações feitas por outro computador.
- Falha de sessão não gera tentativas automáticas contínuas; a tela mantém o aviso e a proteção ao sair para que o operador entre novamente e use `Tentar sincronizar`.
- Nenhuma tabela, registro oficial, snapshot individual ou cópia de segurança foi removida ou migrada nesta etapa.

# Gravação operacional por registros — 23/11/2026

- A segunda etapa foi aplicada inicialmente somente aos dois conjuntos com alterações frequentes: `closing-ops` (Capas e operações relacionadas) e `romaneio-ops` (ticagem, Retidos, observações, descontos e romaneios manuais). Relatórios importados e os demais conjuntos continuam no formato anterior.
- Antes da ativação, a API cria automaticamente a cópia integral `pre-live-v3-2026-11-23` dos dez conjuntos oficiais em `cloud_state_activation_backups_v3`. `cloud_state_records`, o espelho encerrado e os snapshots v2 anteriores não são apagados nem regravados.
- A primeira leitura converte o conjunto oficial para `cloud_state_live_items_v3` com estado `preparing`; ele só fica disponível depois de todos os registros serem inseridos e o estado mudar para `ready`. Uma leitura concorrente espera a preparação terminar e nunca recebe uma cópia parcial.
- Gravações comuns enviam somente os registros incluídos, alterados, removidos ou reposicionados. A versão do conjunto é atualizada atomicamente junto com os registros; se outro computador gravou antes, nenhuma linha local é aplicada e a reconciliação existente refaz a alteração sobre a versão mais recente.
- Com o backup real de 08/11, uma alteração de ticagem caiu de aproximadamente 2,19 MB compactados para 764 bytes (redução estimada de 99,96% no envio), e uma alteração de Capa caiu de 1,38 MB para cerca de 1,7 KB (99,87%). A primeira abertura ainda lê o conjunto completo; a redução principal ocorre nas gravações e sincronizações posteriores.
- O romaneio manual passou a sugerir a última placa do motorista, permitir troca independente da placa e oferecer `Criar já baixado`. Desmarcada, a opção grava o romaneio como `Em aberto`, sem criar situações Entregues, para ticagem posterior. A busca do romaneio manual usa índice em memória e não percorre todo o relatório em cada bipagem.
- No Relatório de diárias, cada motorista aceita valores por dia ou um valor total direto para a quinzena. O total direto substitui a soma dos dias no PDF; um desconto adicional opcional é abatido e exibido separadamente.

Em 24/11/2026, a API de registros individuais passou a codificar chaves e valores com NUL de forma reversível para o Neon. A preparação interrompida pode ser retomada em uma transação, que reconstrói somente o conjunto ainda em preparação a partir da origem preservada. As respostas operacionais aceitam gzip para reduzir o tamanho retornado pela Vercel.

Para Capas, Retidos e os demais registros operacionais, a gravação envia apenas posição ao mover um item e compacta os lotes. A versão de origem é confirmada antes de gerar o lote quando falta cache local. A versão e as alterações continuam sendo aplicadas na mesma transação.

Novas Capas e eventos de Retidos recebem posição antes ou depois do histórico, sem atualizar a posição dos itens existentes. Uma edição simples mantém a posição já gravada. O navegador reutiliza a versão operacional confirmada em memória para evitar clonar todo o histórico no IndexedDB a cada gravação.

A aba Capas reaproveita o índice de documentos já construído e mantém o índice de capas salvas entre trocas de tela. O relatório renderiza 50 capas por página e conserva pesquisa e seleção sobre todo o resultado.

# Endereço, volumes e numeração do romaneio manual — 25/11/2026

- Na criação de romaneios manuais, os documentos entram pela bipagem. O PDF usa os volumes do documento e imprime o endereço do destino e o CEP quando disponíveis no relatório importado. A ausência do endereço não impede gravar ou imprimir. Os relatórios atuais de MD-e e documentos não trazem rua e número. O segundo traz CEP. Se houver um relatório com coluna de endereço, a importação atualiza os dados do documento sem criar outra linha de cobrança.
- Na versão hospedada, o banco reserva os números `RM-...` em sequência compartilhada para que dois operadores recebam números distintos. A reserva começa acima da numeração já conhecida. Se uma reserva não virar um romaneio gravado, pode haver intervalo na sequência.
- A impressão automática depende da confirmação das duas gravações do romaneio no banco, a entrada para ticagem e o registro do histórico manual. Se a sincronização falhar, o fluxo existente de novas tentativas continua disponível. A reserva de número usa uma tabela separada e os números históricos são mantidos.
- Próximas etapas: validar a criação em dois computadores autenticados antes de promover a versão e conferir, com o romaneio impresso e os documentos da viagem em mãos, a identificação das saídas nos registros que já têm número repetido.

# Carregamento após o login e totais de diárias — 25/11/2026

- A entrada consulta as versões em lote e calcula os índices operacionais maiores somente nas telas que usam esses índices. Leituras têm prazo por tentativa e repetem a transferência quando a versão muda durante o download. Uma falha de renderização exibe um aviso com opção de tentar novamente.
- Consultas de versão e leitura evitam preparar tabelas de upload. Quando o esquema operacional e o backup de ativação já existem, a API não repete a preparação. A leitura dos registros individuais usa a versão da mesma consulta que devolve os dados.
- No relatório de diárias, deixar o total quinzenal em branco soma os pagamentos dos dias. Um total preenchido substitui a soma. A prévia e o PDF usam a mesma regra para total bruto, descontos vinculados e manuais, e total a pagar.
- Próxima etapa: conferir a entrada autenticada com o volume real após publicar e acompanhar o tempo de resposta e os erros pela Vercel.

## Correção da leitura operacional em produção — 25/11/2026

- Os registros da Vercel mostraram que a conexão encerrava a resposta durante a consulta em `/api/cloud-items` após o login. A leitura passou a buscar até mil registros por consulta, com até quatro consultas simultâneas, usando o índice já existente e mantendo a ordem do histórico.
- Todos os lotes precisam corresponder à mesma versão. Se outra operação alterar os dados durante a leitura, o aplicativo recomeça a consulta uma vez. A gravação permanece com o mesmo controle de versão.
- Próxima etapa: validar o login com sessão de operação, observar a duração das leituras com a base real e confirmar o acesso às telas de Capas e Romaneios.

## Fechamento da TRD — 07/12/2026

- A TRD passou a incluir por padrão os documentos elegíveis do período sem exigir bipagem. O filtro por bipagem continua disponível como opção. A prévia e o Excel usam a mesma seleção, com os filtros de período e de documentos já faturados.
- Próxima etapa: comparar a prévia e o Excel com o relatório completo da mesma quinzena e conferir os totais por CNPJ do redespacho.

## Arquivamento operacional, Embarque e endereços

- A rotina em `/api/retention` usa uma janela móvel de dois meses de calendário no horário de São Paulo. `vercel.json` agenda a execução diária para 03h UTC. A execução requer `CRON_SECRET` na produção. Consulte a [documentação da Vercel](https://vercel.com/docs/schedules/cron-jobs).
- O arquivamento tira da carga normal as linhas antigas concluídas do relatório geral, romaneios, situações encerradas, capas e cópias completas dos romaneios manuais correspondentes. Os controles de numeração, de bipagem repetida e o cadastro de motoristas conservam somente os dados necessários para funcionar. Mantém na operação os dias de motorista com romaneios abertos ou retidos, documentos ligados a romaneios ativos, entregas recentes, registros sem data confiável e documentos Maex que podem participar do adicional. Os cadastros e chaves do histórico de faturamento e bipagem seguem disponíveis para evitar repetição de cobranças.
- A cópia arquivada e a retirada da operação são confirmadas em uma única transação com verificação de versões. Se alguém gravar durante a preparação, a rotina tenta novamente e preserva a gravação feita pela equipe. O painel Importar permite consultar e baixar os lotes arquivados separadamente do backup da base ativa. Cada JSON histórico é um lote incremental com os dados retirados naquela execução.
- O Embarque passou a aceitar documentos sem baixa. Essa leitura inclui a nota no Embarque sem liberar a nota no fechamento ou baixar um retido. Capas e Coleta mantêm a validação anterior.
- A Ticagem, o Romaneio completo, o histórico de Retidos e o Romaneio manual exibem o endereço e o CEP disponíveis na base. A reimpressão de romaneio manual pode complementar o endereço salvo com o relatório atual quando houver vínculo seguro pela chave do CT-e ou pelo MD-e.
- Próximas etapas: simular o corte com uma cópia atual da produção (`?preview=1` com autorização da rotina), confirmar as contagens e avaliar pendências da Maex e os controles das Capas. Após ativar, conferir o primeiro lote no painel e medir o tempo de entrada.
- A primeira execução na Vercel atingiu o limite de memória. A rotina passou a ler, descompactar e separar o relatório geral em fluxo, descartando cada linha da memória após classificá-la. A simulação calcula somente totais. A gravação mantém a verificação de versão e registra as contagens do lote para conferência na Vercel.
