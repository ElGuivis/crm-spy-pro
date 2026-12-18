import type { ChangelogEntry } from './types';

/** Dezembro de 2026. Mais recente primeiro. */
export const DECEMBER_CHANGELOG: ChangelogEntry[] = [
  {
    version: '4.23.0',
    date: '18 Dez 2026',
    items: [
      { type: 'improvement', text: 'Painel: os números aparecem inteiros e com ponto (4.207 envios, não "4.2k"), os títulos saíram das letras maiúsculas e os cartões ficaram mais limpos, sem o círculo de enfeite no canto' },
      { type: 'improvement', text: 'Painel no celular: dois números por linha e as abas numa linha só, que desliza para o lado. A página ficou bem mais curta' },
      { type: 'improvement', text: 'Painel: mensagens, automações e disparos ficam empilhados ao lado da Matriz RFM, sem cartão grande vazio. Os preços dos planos aparecem com vírgula (R$ 49,90)' },
      { type: 'fix', text: 'Painel: "Respostas da IA" mostra um traço quando a IA não foi usada no período, em vez de 0% e "Precisa atenção" em vermelho' },
      { type: 'improvement', text: 'Integrações no Painel: Online, Pendente e Offline em cores suaves e legíveis, sem a faixa grossa colorida do lado' },
    ],
  },
  {
    version: '4.22.0',
    date: '18 Dez 2026',
    items: [
      { type: 'improvement', text: 'Vendas: o status de cada pedido tem uma cor suave e legível, igual em todas as lojas: verde para pago e entregue, azul para enviado ou em separação, amarelo para aguardando e vermelho para cancelado ou devolvido' },
      { type: 'improvement', text: 'Vendas e Clientes: os totais aparecem com ponto de milhar (9.969 pedidos) e os números ficam alinhados nas tabelas' },
      { type: 'improvement', text: 'Vendas e Clientes no celular: os botões do topo ficam em duas colunas, sem sobrar espaço, e "Excluir dados" vem por último, longe de um toque por engano' },
      { type: 'fix', text: 'Clientes: as iniciais no círculo não ficam mais espremidas em nomes longos, e a coluna Ações não é mais cortada em telas médias (o CPF/CNPJ aparece nas telas grandes e dentro do cliente)' },
    ],
  },
  {
    version: '4.21.0',
    date: '18 Dez 2026',
    items: [
      { type: 'improvement', text: 'Sem emojis na interface: títulos, avisos, listas de lojas e de números de WhatsApp e os exemplos dentro dos campos usam os mesmos ícones do menu, ou só texto. Avisos antigos dentro da conversa aparecem sem o emoji do começo' },
      { type: 'improvement', text: 'Atendimentos: a pílula verde do filtro desliza até a aba escolhida e "Todos" vem primeiro, para a aba marcada aparecer ao abrir. A prioridade usa uma bolinha colorida e a conversa aberta fica em verde-claro' },
      { type: 'improvement', text: 'Atendimentos: mensagem nova, enviada ou recebida, entra com uma animação curta. Ao abrir a conversa, as antigas já aparecem paradas' },
      { type: 'improvement', text: 'No celular, os avisos aparecem no topo da tela e não cobrem mais o campo de digitar da conversa' },
      { type: 'improvement', text: 'A busca mostra o atalho certo para o seu computador: Ctrl K no Windows, ⌘K no Mac' },
    ],
  },
  {
    version: '4.20.0',
    date: '18 Dez 2026',
    items: [
      { type: 'improvement', text: 'Visual mais firme, sem mudar a cara do SpyPro: o verde dos botões ficou um pouco mais escuro para o texto branco ser lido com facilidade, e os textos cinza e vermelhos ganharam contraste. O verde vivo da marca continua no menu, no logo e nos balões da conversa' },
      { type: 'improvement', text: 'Conversa: os balões enviados têm o mesmo verde de sempre, agora com o texto escuro (o branco sobre o verde era difícil de ler). Os vistos de entregue e lida aparecem melhor' },
      { type: 'improvement', text: 'Menus e listas: o item sob o mouse e a conversa escolhida ficam em verde-claro, em vez de verde forte. Os menus abrem a partir do botão tocado' },
      { type: 'improvement', text: 'Movimento mais suave e rápido: os botões afundam de leve ao tocar, janelas e gavetas abrem mais rápido, o fundo escuro atrás das janelas ficou mais leve e as telas carregando mostram blocos com um brilho que passa devagar' },
      { type: 'improvement', text: 'Quem liga "reduzir movimento" no celular ou no computador vê tudo aparecer na hora, sem animação' },
      { type: 'improvement', text: 'Loja Integrada: o botão Sincronizar roda uma etapa por vez (pedidos, clientes, produtos e cupons), como a rodada automática, e não para mais no meio' },
      { type: 'improvement', text: 'WhatsApp: das 25 mensagens de lembrete e promoção por dia em cada número, as 5 últimas ficam só para lembretes (carrinho, pedido não pago, cashback). As promoções param em 20' },
      { type: 'fix', text: 'Melhor Envio: o aviso "token vencido, reconecte" não aparece mais por engano quando duas renovações acontecem ao mesmo tempo' },
    ],
  },
  {
    version: '4.19.0',
    date: '18 Dez 2026',
    items: [
      { type: 'improvement', text: 'Anexo na conversa: uma barra mostra o arquivo subindo, com o botão Cancelar. Em número da API oficial do WhatsApp, foto, vídeo ou áudio num formato que ela não aceita vai como documento, e a prévia avisa antes' },
      { type: 'improvement', text: 'Catálogo WhatsApp: cada produto é cobrado logo que sai. Se a conexão cair no meio, o envio não repete sozinho; a tela pede para conferir a conversa antes de usar "Reenviar", para o cliente não receber em dobro' },
      { type: 'improvement', text: 'Catálogo WhatsApp: dois envios no mesmo número ao mesmo tempo entram em fila, em vez de saírem juntos. Fotos extras que não saíram aparecem no aviso do fim' },
      { type: 'improvement', text: 'Matriz RFM: só o dono e os administradores recalculam; os demais veem o último cálculo, que se atualiza sozinho de madrugada. A segunda compra passa a contar quando é feita em outro dia' },
      { type: 'fix', text: 'Matriz RFM: dois cliques seguidos em "Agir" não criam mais o mesmo público duas vezes' },
    ],
  },
  {
    version: '4.18.0',
    date: '17 Dez 2026',
    items: [
      { type: 'improvement', text: 'Imprimir etiquetas: agora sai UMA folha 10×15 por pedido, com a etiqueta em cima e a DACE resumida embaixo. Uma impressão e um adesivo só por caixa' },
      { type: 'improvement', text: 'A DACE da folha segue o modelo resumido oficial: número, série, emissão, protocolo, transporte, remetente, destinatário, emissor, QR Code, declarações legais e a chave com o código de barras. O CPF sai mascarado, como recomenda a norma' },
      { type: 'improvement', text: 'Para caber a DACE, a etiqueta do Melhor Envio sai um pouco menor (cerca de 3/4 do tamanho). Se não der para montar a DACE de algum pedido, a DACE oficial sai na folha seguinte e a tela avisa' },
    ],
  },
  {
    version: '4.17.0',
    date: '17 Dez 2026',
    items: [
      { type: 'feature', text: 'Envios → Imprimir etiquetas: lista as etiquetas pagas do Enviali e do Melhor Envio que ainda não foram postadas. Marque os pedidos e imprima tudo de uma vez num arquivo 10×15: a etiqueta de cada pedido e, logo depois, a DACE' },
      { type: 'improvement', text: 'A DACE do Enviali, que vinha em folha A4, sai no tamanho da etiqueta, sem cortar nada. A do Melhor Envio sai no modelo resumido dele. Cole as duas do lado de fora da caixa, com o código de barras e o QR Code à vista' },
      { type: 'improvement', text: 'A lista mostra o que já foi impresso (e quantas vezes), para não sair etiqueta em dobro. O menu Envios agora tem "Acompanhar envios" e "Imprimir etiquetas"' },
    ],
  },
  {
    version: '4.16.0',
    date: '17 Dez 2026',
    items: [
      { type: 'feature', text: 'Aniversário: nova régua "Só para quem comprou". O WhatsApp de aniversário vai só para clientes que compraram no período escolhido (6, 12, 24, 36 ou 48 meses); o padrão é 2 anos. A tela mostra quantos aniversariantes por ano recebem em cada opção' },
      { type: 'improvement', text: 'Quem fica fora da régua não recebe WhatsApp nem gera cupom ou gasto de tokens. Antes a mensagem ia para todos os cadastros com data de nascimento, inclusive quem nunca comprou, e quase não vendia' },
    ],
  },
  {
    version: '4.15.0',
    date: '17 Dez 2026',
    items: [
      { type: 'feature', text: 'Catálogo WhatsApp: escolha o que vai junto da foto (nome, preço, tamanhos disponíveis, código) com prévia da legenda. A escolha fica salva e vale na página do catálogo e no botão de catálogo da conversa; tudo desligado manda só a foto' },
      { type: 'fix', text: 'Catálogo na conversa: a colagem com 2 ou 3 fotos já chegava ao cliente, mas o histórico mostrava só a 1ª foto. Agora o histórico mostra a própria colagem (e cada foto, quando vão separadas)' },
      { type: 'improvement', text: 'Proteção do número de WhatsApp: as automações respeitam um limite por dia em cada número (lembretes e promoções; aniversário e reativação têm limite próprio) e saem com intervalos maiores. Avisos de pedido continuam saindo normalmente' },
      { type: 'improvement', text: 'Quando o número volta depois de cair, ele fica 3 dias só com avisos de pedido, devagar, para o WhatsApp não bloquear de novo. Aniversário, carrinho e reativação esperam esse período' },
    ],
  },
  {
    version: '4.14.0',
    date: '17 Dez 2026',
    items: [
      { type: 'feature', text: 'Atendimento: o botão de anexar (clipe) agora funciona. Mande fotos, vídeos, áudios, PDFs e outros arquivos de até 16 MB; o texto da caixa vira a legenda' },
      { type: 'feature', text: 'No celular, "Tirar foto" abre a câmera para mandar a foto na hora; "Fotos e vídeos" abre a galeria' },
      { type: 'improvement', text: 'No computador dá para arrastar o arquivo para a conversa ou colar uma imagem com Ctrl+V. Antes de enviar aparece a prévia, com o X para desistir' },
      { type: 'improvement', text: 'Fotos grandes do celular são reduzidas antes de subir (mais rápido no 4G) e vídeos do iPhone saem como vídeo no WhatsApp do cliente' },
    ],
  },
  {
    version: '4.13.0',
    date: '17 Dez 2026',
    items: [
      { type: 'feature', text: 'Matriz RFM com lucro (só dono e admins veem): a seção "Onde está o lucro" compara a fatia de clientes de cada grupo com a fatia do lucro, com a margem e o lucro por cliente' },
      { type: 'feature', text: 'O lucro aparece também em cada grupo, em cada segmento, nos quadrados da matriz (opção "Lucro") e em cada cliente; a lista de clientes ganhou a ordem "Mais lucro na janela"' },
      { type: 'improvement', text: 'O lucro segue a conta da aba Lucro real do Painel (antes dos custos fixos). Enquanto taxas das formas de pagamento e imposto não estiverem cadastrados, a página avisa que o lucro aparece maior que o real e leva direto à aba para cadastrar' },
    ],
  },
  {
    version: '4.12.0',
    date: '17 Dez 2026',
    items: [
      { type: 'feature', text: 'Matriz RFM nova: os clientes ficam em 4 grupos (Proteger os melhores, Recuperar quem está esfriando, Garantir a 2ª compra, Reativar ou limpar) e cada grupo diz o próximo passo, o cupom indicado e quantas vezes falar com a pessoa' },
      { type: 'feature', text: 'Os botões "Campanha no WhatsApp" e "Campanha por e-mail" criam o público na hora e abrem Disparos ou E-mail Marketing com ele já escolhido; nada é enviado sem você revisar' },
      { type: 'improvement', text: 'A matriz considera só os últimos 24 meses e a régua de "há quanto tempo comprou" segue o ciclo de recompra da sua loja. Quem não compra há mais de 24 meses vai para a base histórica, que recebe só e-mail' },
      { type: 'improvement', text: 'Em "Ajustar régua" dá para escolher a janela (12, 24 ou 36 meses) e as notas; "Como ler esta página" explica cada nota com os números da loja' },
      { type: 'improvement', text: 'Mostra o que mudou nos últimos 30 dias (quem subiu porque comprou de novo e quem caiu), avisos, o que cada segmento mais compra e quanto depende de cupom' },
      { type: 'fix', text: 'O cálculo da loja do Bling voltou a rodar todo dia, e a campanha de e-mail para um público da matriz voltou a funcionar' },
    ],
  },
  {
    version: '4.11.0',
    date: '01 Dez 2026',
    items: [
      { type: 'feature', text: 'Notificações no celular: aviso de venda confirmada e de cliente esperando atendimento, mesmo com o app fechado. Ative em Configurações → Notificações → Notificações no celular, escolha por aparelho o que receber (vendas, atendimento) e toque em "Enviar teste"' },
      { type: 'feature', text: 'SpyPro na Tela de Início: no iPhone (iOS 16.4 ou mais novo), abra spypro.com.br no Safari → Compartilhar → Adicionar à Tela de Início e entre pelo ícone; no Android funciona direto no Chrome, e dá para instalar pelo menu ⋮' },
      { type: 'improvement', text: 'O aviso chega em cerca de 1 segundo e, ao tocar, abre direto a venda ou a conversa; no Android aparece o ícone do espião na barra de status' },
      { type: 'improvement', text: 'Cada pessoa da equipe só recebe o que pode ver (vendas ou atendimento); conversa com responsável avisa só o responsável, e no máximo 1 aviso por conversa a cada 2 minutos' },
      { type: 'improvement', text: 'Atualizações de segurança das bibliotecas do sistema, sem mudança no uso' },
    ],
  },
];
