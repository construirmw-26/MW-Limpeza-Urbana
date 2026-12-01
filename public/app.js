"use strict";
/* Coleta de Campo — lógica do app (versão em nuvem, multiusuário).
   Antes os dados ficavam só no celular (localStorage); agora tudo passa
   pela API do servidor, então toda a equipe vê os mesmos registros. */

let CURRENT_USER = null;
let ENTRIES = [];
let CIDADES = [];
let RUAS = []; // ruas da cidade selecionada em "+ Registro" (cadastradas só pelo admin)
let SERVICOS = []; // serviços cadastrados (aba Serviços) — {id, nome, unidade}
let METAS = {};
let CONFIG = {};
let fotoAntesData = null, fotoDepoisData = null;
// Miniatura da foto recém-tirada (só existe quando uma foto NOVA foi
// escolhida no formulário; ao editar sem trocar a foto fica null e o
// servidor mantém a miniatura que já tinha).
let fotoAntesMini = null, fotoDepoisMini = null;
let editandoOriginal = null; // registro que está sendo editado (quando em modo edição)
let editandoId = null; // id do registro sendo editado, ou null quando é um lançamento novo

// Unidade de medida de um serviço pelo nome (usada em "+ Registro" e nas
// Metas). "R$" é tratado como custo fixo mensal (mostra só o campo Valor);
// qualquer outra unidade usa o formulário de extensão/largura/lados.
function unidadeDoServico(nome){
  const s = SERVICOS.find(s=>s.nome===nome);
  return s ? s.unidade : '';
}
// Valor cobrado por unidade de medida (R$/m², R$/m, R$/ha) cadastrado na aba
// Serviços — usado para calcular o valor final de cada lançamento e o total
// de cada serviço no relatório de Medição. Não se aplica a serviços "R$"
// (custo fixo mensal), que já têm o valor digitado direto no registro.
// Cada cidade tem seu próprio contrato, então cada cidade tem seu próprio
// valor pra esse serviço — não existe mais um "valor padrão" geral: se a
// cidade não tiver um valor específico cadastrado, o valor é 0 (na prática
// o serviço nem deveria aparecer pra lançar registro nessa cidade — ver
// servicoDisponivelNaCidade()).
function valorUnitarioDoServico(nome, cidadeNome){
  const s = SERVICOS.find(s=>s.nome===nome);
  if(!s) return 0;
  const cidadeObj = cidadeNome ? CIDADES.find(c=>c.nome===cidadeNome) : null;
  if(cidadeObj && s.precosPorCidade && s.precosPorCidade[cidadeObj.id] !== undefined && s.precosPorCidade[cidadeObj.id] !== null && s.precosPorCidade[cidadeObj.id] !== ''){
    return parseFloat(s.precosPorCidade[cidadeObj.id]) || 0;
  }
  return 0;
}

// Um serviço só "existe" numa cidade quando o administrador cadastrou um
// valor específico pra ela na aba Serviços — algumas cidades não têm todos
// os serviços (contratos diferentes), então o serviço fica escondido nas
// cidades onde ele não tem valor cadastrado. Pra quem não é admin, o
// servidor não manda os valores (são sensíveis), só a lista de cidades
// onde o serviço tem valor cadastrado (cidadesDisponiveis) — dá pra saber
// se o serviço "existe" ali sem saber quanto custa.
function servicoDisponivelNaCidade(nomeServico, cidadeId){
  if(!cidadeId) return false;
  const s = SERVICOS.find(s=>s.nome===nomeServico);
  if(!s) return false;
  if(s.precosPorCidade){
    const v = s.precosPorCidade[cidadeId];
    return v !== undefined && v !== null && v !== '';
  }
  if(s.cidadesDisponiveis) return s.cidadesDisponiveis.includes(cidadeId);
  return false;
}

// Id da cidade selecionada agora em "+ Registro" (admin escolhe pelo nome;
// encarregado já tem a cidade fixa, sem precisar olhar CIDADES que pra ele
// nem vem carregada).
function cidadeIdAtualForm(){
  const nomeCidade = document.getElementById('f-cidade').value;
  if(!nomeCidade) return null;
  if(souAdmin()){
    const c = CIDADES.find(c=>c.nome === nomeCidade);
    return c ? c.id : null;
  }
  return (CURRENT_USER && CURRENT_USER.cidadeId) || null;
}
// Um registro já salvo guarda sua própria unidade (denormalizada no momento
// da criação); registros antigos (antes dessa mudança) não têm esse campo,
// então caímos de volta na regra antiga (só "Equipe Padrão" era valor fixo).
function entryIsValorFixo(e){
  return (e.unidade || (e.servico === 'Equipe Padrão' ? 'R$' : 'm²')) === 'R$';
}

// ------------------------------- API ---------------------------------
async function api(method, path, body){
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if(body !== undefined){
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch(e){ /* sem corpo */ }
  if(!res.ok){
    const msg = (data && data.erro) ? data.erro : ('Erro ' + res.status);
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

function hoje(){ return new Date().toISOString().slice(0,10); }

// Monta "Rua X, nº 123 - Bairro" a partir dos campos denormalizados no
// registro (vindos da rua cadastrada no momento em que o registro foi criado).
// Serviço "R$" (ajuda de custo mensal) não tem rua — mostra um rótulo fixo
// em vez de deixar em branco, pra não parecer que faltou preencher algo.
function enderecoCompleto(e){
  if(!e.rua && entryIsValorFixo(e)) return 'Ajuda de custo mensal (sem local)';
  let s = e.rua || '';
  if(e.numero) s += ', nº ' + e.numero;
  if(e.bairro) s += ' - ' + e.bairro;
  return s;
}

function toast(msg){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), 1800);
}

// Modal de confirmação próprio (não depende de window.confirm, que em
// alguns navegadores de celular/apps não funciona direito).
function confirmarAcao(msg, onConfirm, opcoes){
  document.getElementById('modal-msg').textContent = msg;
  // Por padrão é um botão vermelho "Excluir"; dá pra trocar o texto/cor
  // quando a confirmação não é de exclusão (ex: adicionar ruas em lote).
  const btn = document.getElementById('modal-confirm');
  btn.textContent = (opcoes && opcoes.textoBotao) || 'Excluir';
  btn.style.background = (opcoes && opcoes.corBotao) || 'var(--danger)';
  document.getElementById('modal-overlay').classList.remove('hidden');
  const btnConfirm = document.getElementById('modal-confirm');
  const btnCancel = document.getElementById('modal-cancel');
  function fechar(){
    document.getElementById('modal-overlay').classList.add('hidden');
    btnConfirm.removeEventListener('click', onOk);
    btnCancel.removeEventListener('click', onCancel);
  }
  function onOk(){ fechar(); onConfirm(); }
  function onCancel(){ fechar(); }
  btnConfirm.addEventListener('click', onOk);
  btnCancel.addEventListener('click', onCancel);
}

// ------------------------------ Login ----------------------------------
async function checarSessao(){
  try{
    CURRENT_USER = await api('GET', '/api/me');
    await entrarNoApp();
  }catch(e){
    document.getElementById('login-screen').classList.remove('hidden');
    document.getElementById('app-root').classList.add('hidden');
  }
}

async function fazerLogin(){
  const usuario = document.getElementById('login-usuario').value.trim();
  const senha = document.getElementById('login-senha').value;
  const erroEl = document.getElementById('login-erro');
  erroEl.textContent = '';
  if(!usuario || !senha){ erroEl.textContent = 'Preencha usuário e senha.'; return; }
  const btn = document.getElementById('login-btn');
  btn.disabled = true; btn.textContent = 'Entrando...';
  try{
    CURRENT_USER = await api('POST', '/api/login', { usuario, senha });
    document.getElementById('login-senha').value = '';
    await entrarNoApp();
  }catch(e){
    erroEl.textContent = e.message || 'Não foi possível entrar.';
  }finally{
    btn.disabled = false; btn.textContent = 'Entrar';
  }
}

async function fazerLogout(){
  try{ await api('POST', '/api/logout'); }catch(e){}
  CURRENT_USER = null;
  document.getElementById('app-root').classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
}

function souAdmin(){ return CURRENT_USER && CURRENT_USER.role === 'admin'; }

async function entrarNoApp(){
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-root').classList.remove('hidden');
  document.getElementById('quem-nome').textContent = 'Olá, ' + CURRENT_USER.nome;
  document.getElementById('tab-usuarios').classList.toggle('hidden', !souAdmin());
  document.getElementById('tab-cidades').classList.toggle('hidden', !souAdmin());
  document.getElementById('tab-servicos').classList.toggle('hidden', !souAdmin());
  // Exportar (relatórios de Medição/Fotos) mostra valores de cobrança —
  // só o administrador tem acesso.
  document.getElementById('tab-exportar').classList.toggle('hidden', !souAdmin());
  document.getElementById('nota-add-cidade').classList.toggle('hidden', !souAdmin());
  document.getElementById('f-data').value = hoje();
  await refreshConfig();
  // Identificação da empresa: só o administrador edita.
  ['cfg-empresa','cfg-cnpj','cfg-contrato'].forEach(id=>{
    document.getElementById(id).readOnly = !souAdmin();
  });
  if(souAdmin()){
    await refreshCidades();
  }
  await refreshServicos(); // todo mundo escolhe serviço em "+ Registro", não só o admin
  popularSelectCidade();
  popularSelectServico();
  renderLista();
}

// ------------------------------ Dados ------------------------------------
async function refreshEntries(){ ENTRIES = await api('GET', '/api/entries'); }
async function refreshCidades(){ CIDADES = await api('GET', '/api/cidades'); }
async function refreshServicos(){ SERVICOS = await api('GET', '/api/servicos'); }
async function refreshConfig(){
  CONFIG = await api('GET', '/api/config');
  document.getElementById('cfg-empresa').value = CONFIG.empresa || '';
  document.getElementById('cfg-cnpj').value = CONFIG.cnpj || '';
  document.getElementById('cfg-contrato').value = CONFIG.contrato || '';
}

// Administrador escolhe a cidade em cada registro; encarregado só tem a
// própria cidade (fixa, atribuída pelo administrador na aba Usuários).
function popularSelectCidade(){
  const sel = document.getElementById('f-cidade');
  const aviso = document.getElementById('sem-cidade-aviso');
  if(souAdmin()){
    const atual = sel.value;
    const nomes = CIDADES.map(c=>c.nome);
    sel.innerHTML = '<option value="">Selecione a cidade...</option>' + nomes.map(n=>`<option value="${n}">${n}</option>`).join('');
    if(nomes.includes(atual)) sel.value = atual;
    sel.disabled = false;
    aviso.classList.add('hidden');
  } else if(CURRENT_USER.cidadeNome){
    sel.innerHTML = `<option value="${CURRENT_USER.cidadeNome}">${CURRENT_USER.cidadeNome}</option>`;
    sel.value = CURRENT_USER.cidadeNome;
    sel.disabled = true;
    aviso.classList.add('hidden');
  } else {
    sel.innerHTML = '<option value="">Nenhuma cidade atribuída</option>';
    sel.disabled = true;
    aviso.classList.remove('hidden');
  }
  atualizarBotaoSalvar();
  atualizarRuasPelaCidade();
}

let ultimoEquipeSugerida = ''; // último valor preenchido automaticamente, para não sobrescrever o que a pessoa digitou

// Cada cidade já tem um "Responsável / encarregado fixo" cadastrado na aba
// Cidades — ao escolher a cidade em "+ Registro", sugerimos esse nome no
// campo "Equipe / Encarregado" sozinho, sem precisar digitar de novo. Se a
// pessoa alterar o campo manualmente, a sugestão não mexe mais nele.
function sugerirEquipe(){
  const nomeCidade = document.getElementById('f-cidade').value;
  let responsavel = '';
  if(nomeCidade){
    if(souAdmin()){
      const c = CIDADES.find(c=>c.nome === nomeCidade);
      responsavel = (c && c.responsavel) ? c.responsavel : '';
    } else {
      responsavel = CURRENT_USER.cidadeResponsavel || '';
    }
  }
  const campo = document.getElementById('f-equipe');
  if(campo.value.trim() === '' || campo.value === ultimoEquipeSugerida){
    campo.value = responsavel;
    ultimoEquipeSugerida = responsavel;
  }
}

// A rua é sempre escolhida de uma lista já cadastrada pelo administrador
// (aba Cidades) — nunca digitada livremente, para manter os endereços
// padronizados. Aqui buscamos as ruas da cidade selecionada no formulário.
async function atualizarRuasPelaCidade(){
  sugerirEquipe();
  document.getElementById('f-rua-busca').value = ''; // cidade nova: começa a busca do zero
  const nomeCidade = document.getElementById('f-cidade').value;
  if(!nomeCidade){
    RUAS = [];
    popularSelectRua();
    popularSelectServico(); // cidade limpa: lista de serviços some (cada cidade tem os seus)
    return;
  }
  let cidadeId = null;
  if(souAdmin()){
    const c = CIDADES.find(c=>c.nome === nomeCidade);
    cidadeId = c ? c.id : null;
  } else {
    cidadeId = CURRENT_USER.cidadeId || null;
  }
  try{
    RUAS = cidadeId ? await api('GET', '/api/ruas?cidadeId=' + encodeURIComponent(cidadeId)) : [];
  }catch(e){
    RUAS = [];
  }
  popularSelectRua();
  popularSelectServico(); // recarrega os serviços disponíveis pra cidade escolhida
}

// Busca de rua: o campo de texto em cima da lista filtra as ruas enquanto
// digita (sem diferenciar maiúscula/minúscula nem acento — "cecilia" acha
// "Cecília"), procurando no nome, no número e no bairro. Se sobrar só uma
// rua, ela já fica selecionada sozinha.
function normalizarBusca(t){
  return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function filtrarRuas(){
  popularSelectRua(true);
}

function popularSelectRua(veioDaBusca){
  const selCidade = document.getElementById('f-cidade');
  const sel = document.getElementById('f-rua');
  const busca = document.getElementById('f-rua-busca');
  const aviso = document.getElementById('sem-rua-aviso');
  if(!selCidade.value){
    sel.innerHTML = '<option value="">Selecione a cidade primeiro...</option>';
    sel.disabled = true;
    busca.value = ''; busca.disabled = true;
    aviso.classList.add('hidden');
  } else if(RUAS.length === 0){
    sel.innerHTML = '<option value="">Nenhuma rua cadastrada</option>';
    sel.disabled = true;
    busca.value = ''; busca.disabled = true;
    aviso.classList.remove('hidden');
  } else {
    const atual = sel.value;
    const termo = normalizarBusca(busca.value);
    const rotulo = r => r.nome + (r.numero ? ', nº ' + r.numero : '') + (r.bairro ? ' - ' + r.bairro : '');
    const ordenadas = [...RUAS].sort((a,b)=>(a.nome||'').localeCompare(b.nome||'', 'pt-BR'));
    let visiveis = termo
      ? ordenadas.filter(r => normalizarBusca(rotulo(r)).includes(termo))
      : ordenadas;
    // A rua que já estava escolhida continua na lista mesmo que não bata
    // com o que foi digitado (pra não "sumir" a escolha sem querer).
    const ruaAtual = RUAS.find(r=>r.id===atual);
    if(ruaAtual && !visiveis.includes(ruaAtual) && !veioDaBusca) visiveis = [ruaAtual, ...visiveis];

    let primeira;
    if(visiveis.length === 0) primeira = '<option value="">Nenhuma rua encontrada com "' + busca.value.replace(/</g,'&lt;') + '"</option>';
    else if(termo) primeira = '<option value="">' + visiveis.length + ' rua(s) encontrada(s) — escolha...</option>';
    else primeira = '<option value="">Selecione a rua...</option>';
    sel.innerHTML = primeira + visiveis.map(r=>`<option value="${r.id}">${rotulo(r).replace(/</g,'&lt;')}</option>`).join('');

    if(visiveis.length === 1 && termo) sel.value = visiveis[0].id;
    else if(visiveis.some(r=>r.id===atual)) sel.value = atual;
    else sel.value = '';
    sel.disabled = false;
    busca.disabled = false;
    aviso.classList.add('hidden');
  }
  atualizarBotaoSalvar();
}

// Serviços "R$" (custo mensal fixo, tipo "Equipe Padrão") são ajuda de
// custo lançada só pelo administrador — não aparecem pra encarregado
// escolher, nem no "+ Registro" principal nem nas linhas extras. Além
// disso, cada cidade só mostra os serviços que têm valor cadastrado pra
// ela (ver servicoDisponivelNaCidade) — sem cidade escolhida ainda, não
// dá pra saber quais serviços ela tem, então a lista fica vazia.
function servicosDisponiveisParaLancar(){
  const porPermissao = souAdmin() ? SERVICOS : SERVICOS.filter(s=>s.unidade !== 'R$');
  const cidadeId = cidadeIdAtualForm();
  if(!cidadeId) return [];
  return porPermissao.filter(s=>servicoDisponivelNaCidade(s.nome, cidadeId));
}

function popularSelectServico(){
  const sel = document.getElementById('f-servico');
  const aviso = document.getElementById('sem-servico-aviso');
  const cidadeEscolhida = !!document.getElementById('f-cidade').value;
  const disponiveis = servicosDisponiveisParaLancar();
  const atual = sel.value;
  // Editando um registro antigo cujo serviço não tem mais valor cadastrado
  // nessa cidade: mantemos ele na lista pra não travar a edição, só não
  // deixamos escolher esse serviço num lançamento novo.
  const extra = (editandoId && atual && !disponiveis.some(s=>s.nome===atual)) ? SERVICOS.find(s=>s.nome===atual) : null;
  const lista = extra ? [...disponiveis, extra] : disponiveis;
  if(lista.length === 0){
    sel.innerHTML = '<option value="">Nenhum serviço cadastrado</option>';
    sel.disabled = true;
    aviso.textContent = cidadeEscolhida
      ? 'Essa cidade ainda não tem nenhum serviço com valor cadastrado — peça ao administrador para cadastrar o valor na aba "Serviços".'
      : 'Escolha a cidade primeiro para ver os serviços cadastrados nela.';
    aviso.classList.remove('hidden');
  } else {
    sel.innerHTML = '<option value="">Selecione...</option>' + lista.map(s=>`<option value="${s.nome}">${s.nome}</option>`).join('');
    if(lista.some(s=>s.nome===atual)) sel.value = atual;
    sel.disabled = false;
    aviso.classList.add('hidden');
  }
  atualizarBotaoSalvar();
  toggleServicoFields();
}

function atualizarBotaoSalvar(){
  const btn = document.getElementById('btn-salvar');
  const semCidade = !document.getElementById('sem-cidade-aviso').classList.contains('hidden');
  // Serviço "R$" (ajuda de custo mensal) não precisa de rua cadastrada —
  // não trava o botão de salvar só por causa da rua nesse caso.
  const isValorFixo = unidadeDoServico(document.getElementById('f-servico').value) === 'R$';
  const semRua = !isValorFixo && !document.getElementById('sem-rua-aviso').classList.contains('hidden');
  const semServico = !document.getElementById('sem-servico-aviso').classList.contains('hidden');
  btn.disabled = semCidade || semRua || semServico;
}

// ------------------------------- Tabs ------------------------------------
document.addEventListener('DOMContentLoaded', ()=>{
  document.querySelectorAll('.tab').forEach(tab=>{
    tab.addEventListener('click', async ()=>{
      document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));
      document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById('view-'+tab.dataset.tab).classList.add('active');
      if(tab.dataset.tab === 'lista') await renderLista();
      if(tab.dataset.tab === 'metas') await renderMetas();
      if(tab.dataset.tab === 'cidades' && souAdmin()) await renderCidades();
      if(tab.dataset.tab === 'servicos' && souAdmin()) await renderServicos();
      if(tab.dataset.tab === 'usuarios' && souAdmin()) await renderUsuarios();
      if(tab.dataset.tab === 'exportar') await renderFiltrosExport();
    });
  });

  // Cada foto tem dois campos que preenchem a mesma foto: um normal (que
  // no iPhone/computador mostra o menu "Tirar foto / Fototeca") e um que
  // abre a câmera direto (-cam). No Android mais novo o campo normal só
  // abre a galeria, sem câmera — então lá tocar no quadro abre a câmera
  // direto, e embaixo aparece o link "ou escolher da galeria".
  if(/Android/i.test(navigator.userAgent)){
    for(const lado of ['antes','depois']){
      document.getElementById('f-'+lado).classList.add('foto-file');
      document.getElementById('f-'+lado+'-cam').classList.remove('foto-file');
      document.querySelector('label[for="f-'+lado+'"]').classList.remove('hidden');
    }
  }
  for(const id of ['f-antes','f-antes-cam']) setupPhotoInput(id,'preview-antes', (v, mini)=>{ fotoAntesData=v; fotoAntesMini=mini; });
  for(const id of ['f-depois','f-depois-cam']) setupPhotoInput(id,'preview-depois', (v, mini)=>{ fotoDepoisData=v; fotoDepoisMini=mini; });

  checarSessao();
});

// ---------------------- Fotos (captura no celular) ------------------------
// A câmera do celular tira fotos de vários MB — guardar isso puro no
// registro deixa o banco de dados enorme (cada foto vira um texto gigante
// no JSON) e é por isso que o app e o relatório fotográfico ficavam lentos
// mesmo com poucas fotos. Antes de guardar, redimensionamos a foto pra no
// máximo 1600px no lado maior e comprimimos como JPEG — fica leve (uns
// 100-300 KB em vez de vários MB) sem perder qualidade visível num
// relatório impresso/PDF.
async function carregarBitmap(file){
  let bitmap;
  try{
    // 'from-image' já aplica a rotação certa (fotos tiradas na vertical no
    // celular vêm com essa informação separada do pixel em si — sem isso
    // elas apareceriam deitadas no relatório).
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  }catch(e){
    // Navegador sem suporte a createImageBitmap com orientação — cai pra um
    // jeito mais simples (funciona, só pode sair sem a rotação certa em
    // fotos tiradas na vertical).
    bitmap = await new Promise((resolve, reject)=>{
      const img = new Image();
      img.onload = ()=>resolve(img);
      img.onerror = ()=>reject(new Error('Não consegui abrir essa imagem.'));
      img.src = URL.createObjectURL(file);
    });
  }
  return bitmap;
}

function redimensionarBitmap(bitmap, maxLado, qualidade){
  const largura = bitmap.width, altura = bitmap.height;
  const escala = Math.min(1, maxLado / Math.max(largura, altura));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(largura * escala));
  canvas.height = Math.max(1, Math.round(altura * escala));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', qualidade);
}

async function comprimirFoto(file, maxLado, qualidade){
  return redimensionarBitmap(await carregarBitmap(file), maxLado, qualidade);
}

// Cada foto é guardada em DUAS versões: a "completa" (até 1600px, pra
// quem precisar da foto em boa resolução — ZIP, abrir a foto sozinha) e uma
// "miniatura" bem leve (até 800px, umas dezenas de KB) que é a usada na
// lista de registros e no relatório fotográfico. No relatório a foto
// aparece num quadrinho pequeno — não precisa baixar a versão grande pra
// isso, e com a miniatura ele abre muito mais rápido.
const MINI_LADO = 800, MINI_QUALIDADE = 0.65;
async function gerarVersoesFoto(file){
  const bitmap = await carregarBitmap(file);
  return {
    completa: redimensionarBitmap(bitmap, 1600, 0.72),
    mini: redimensionarBitmap(bitmap, MINI_LADO, MINI_QUALIDADE),
  };
}

// Qual versão mostrar numa tela/relatório: a miniatura se existir (fotos
// novas e fotos antigas já otimizadas), senão a completa.
function fotoParaExibir(e, campo){
  return e[campo + 'Mini'] || e[campo] || null;
}

function setupPhotoInput(inputId, previewId, setter){
  const input = document.getElementById(inputId);
  input.addEventListener('change', async ()=>{
    const file = input.files[0];
    if(!file) return;
    document.getElementById(previewId).innerHTML = '<span>Processando foto...</span>';
    try{
      const v = await gerarVersoesFoto(file);
      setter(v.completa, v.mini);
      document.getElementById(previewId).innerHTML = '<img src="'+v.mini+'">';
    }catch(e){
      toast('Não consegui processar essa foto — tenta tirar de novo ou escolher outra.');
      document.getElementById(previewId).innerHTML = '<span>⚠️ Falha ao carregar</span>';
      input.value = '';
    }
  });
}

// Serviços com unidade "R$" (cadastrados na aba Serviços) são custo mensal
// de valor fixo, não medida por extensão/largura/lados — o formulário troca
// um grupo de campos pelo outro. Serviços em "m" (comprimento linear, como
// meio-fio) não usam largura — só extensão × lados.
// Versão genérica de toggleServicoFields, reaproveitada tanto no serviço
// principal ("f-...") quanto em cada linha extra de "+ Outro serviço nesta
// mesma rua" (prefixo "se<seq>-...").
function toggleServicoFieldsGeneric(idServico, idGrpMedidas, idGrpValor, idGrpLargura){
  const servico = document.getElementById(idServico).value;
  const unidade = unidadeDoServico(servico);
  const isValorFixo = unidade === 'R$';
  const isLinear = unidade === 'm';
  document.getElementById(idGrpMedidas).style.display = isValorFixo ? 'none' : '';
  document.getElementById(idGrpValor).style.display = isValorFixo ? '' : 'none';
  document.getElementById(idGrpLargura).style.display = isLinear ? 'none' : '';
  // Serviços "R$" têm um valor mensal padrão cadastrado na aba Serviços (pode
  // variar por cidade) — pré-preenche o campo Valor ao escolher o serviço
  // usando o valor da cidade já selecionada (só quando ainda está vazio, pra
  // não sobrescrever o que a pessoa já digitou; num registro em edição,
  // editarRegistro() preenche o valor real logo depois desta chamada, então
  // o padrão aqui não atrapalha).
  if(isValorFixo){
    const valorInput = document.getElementById(idServico.replace('-servico','-valor'));
    if(valorInput && !valorInput.value){
      const cidadeAtual = document.getElementById('f-cidade').value;
      const padrao = valorUnitarioDoServico(servico, cidadeAtual);
      if(padrao) valorInput.value = padrao;
    }
  }
}

function toggleServicoFields(){
  toggleServicoFieldsGeneric('f-servico','grp-medidas','grp-valor','grp-largura');
  // Serviço "R$" (custo mensal fixo, tipo "Equipe Padrão") é uma ajuda de
  // custo da cidade — não tem local físico nem foto, então esses campos
  // ficam escondidos (o valor continua opcional de editar, só não é
  // obrigatório preencher rua/foto — ver salvarRegistro()).
  const servico = document.getElementById('f-servico').value;
  const isValorFixo = unidadeDoServico(servico) === 'R$';
  document.getElementById('grp-rua').style.display = isValorFixo ? 'none' : '';
  document.getElementById('grp-fotos').style.display = isValorFixo ? 'none' : '';
  document.getElementById('btn-add-servico').classList.toggle('hidden', isValorFixo);
  atualizarBotaoSalvar();
}

// --------------------- Vários serviços na mesma rua -----------------------
// Às vezes a equipe executa mais de um serviço na mesma rua e tira a mesma
// foto de antes/depois pros dois (ex: capina + roçada). Em vez de obrigar a
// pessoa a preencher rua/data/fotos de novo pra cada serviço, deixamos
// adicionar "linhas" extras de serviço no mesmo formulário — ao salvar, cada
// linha vira um registro separado (mesma rua/data/equipe/obs/fotos), sem
// mudar como os registros já existentes funcionam (relatórios, metas etc.
// continuam vendo um serviço por registro, igual sempre foi).
let extrasServico = []; // sequenciais das linhas extras atualmente na tela

function linhaServicoHTML(seq){
  const opts = '<option value="">Selecione...</option>' + servicosDisponiveisParaLancar().map(s=>`<option value="${s.nome}">${s.nome}</option>`).join('');
  return `
    <div class="card servico-extra" id="se${seq}-card" style="margin-top:10px;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <h2 style="margin:0;">Outro serviço nesta mesma rua</h2>
        <button type="button" class="btn btn-outline" style="width:auto;margin:0;padding:6px 12px;font-size:12.5px;" onclick="removerLinhaServico(${seq})">Remover</button>
      </div>
      <label>Serviço Executado</label>
      <select id="se${seq}-servico" onchange="toggleServicoFieldsGeneric('se${seq}-servico','se${seq}-grp-medidas','se${seq}-grp-valor','se${seq}-grp-largura')">${opts}</select>
      <div id="se${seq}-grp-medidas">
        <div class="row2">
          <div>
            <label>Extensão (m)</label>
            <input type="number" id="se${seq}-extensao" placeholder="Ex: 350" min="0" step="1">
          </div>
          <div id="se${seq}-grp-largura">
            <label>Largura (m)</label>
            <input type="number" id="se${seq}-largura" placeholder="Ex: 2" min="0" step="0.1">
          </div>
        </div>
        <label>Lados executados</label>
        <input type="number" id="se${seq}-lados" min="1" step="1" value="1" placeholder="Ex: 1">
      </div>
      <div id="se${seq}-grp-valor" style="display:none;">
        <label>Valor (R$) — custo mensal fixo da cidade</label>
        <input type="number" id="se${seq}-valor" placeholder="Ex: 1500.00" min="0" step="0.01">
      </div>
    </div>`;
}

let proximoSeqServico = 1;
function adicionarLinhaServico(){
  const seq = proximoSeqServico++;
  extrasServico.push(seq);
  document.getElementById('servicos-extra').insertAdjacentHTML('beforeend', linhaServicoHTML(seq));
}

function removerLinhaServico(seq){
  extrasServico = extrasServico.filter(s=>s!==seq);
  const el = document.getElementById('se'+seq+'-card');
  if(el) el.remove();
}

function limparLinhasServico(){
  document.getElementById('servicos-extra').innerHTML = '';
  extrasServico = [];
}

// Lê os valores de uma "linha" de serviço (a principal, prefixo "f", ou uma
// extra, prefixo "se<seq>") já considerando a unidade do serviço escolhido
// (esconde extensão/largura/lados quando é valor fixo, esconde largura
// quando é medida só em comprimento).
function lerLinhaServico(prefix){
  const servico = document.getElementById(prefix+'-servico').value;
  const unidade = unidadeDoServico(servico);
  const isValorFixo = unidade === 'R$';
  const isLinear = unidade === 'm';
  return {
    servico,
    extensao: isValorFixo ? '' : document.getElementById(prefix+'-extensao').value,
    largura: (isValorFixo || isLinear) ? '' : document.getElementById(prefix+'-largura').value,
    lados: isValorFixo ? '' : (document.getElementById(prefix+'-lados').value || '1'),
    valor: isValorFixo ? document.getElementById(prefix+'-valor').value : '',
  };
}

function resetForm(){
  ['f-extensao','f-largura','f-valor','f-equipe','f-obs'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('f-cidade').value='';
  document.getElementById('f-servico').value='';
  document.getElementById('f-lados').value='1';
  document.getElementById('f-data').value = hoje();
  fotoAntesData = null; fotoDepoisData = null;
  fotoAntesMini = null; fotoDepoisMini = null;
  document.getElementById('preview-antes').innerHTML = '<span>📷 Antes</span>';
  document.getElementById('preview-depois').innerHTML = '<span>📷 Depois</span>';
  ['f-antes','f-antes-cam','f-depois','f-depois-cam'].forEach(id=>document.getElementById(id).value = '');
  toggleServicoFields();
  popularSelectCidade(); // repõe a cidade (fixa p/ encarregado) e já recarrega as ruas dela
  limparLinhasServico();
  sairDoModoEdicao();
}

// ---------------------------- Editar registro -----------------------------
// Ativa o "modo edição": abre a aba "+ Registro" já preenchida com os dados
// do registro escolhido na lista. Salvar Registro passa a enviar PUT em vez
// de POST; Cancelar (ou salvar com sucesso) volta ao modo de lançar novo.
async function editarRegistro(id){
  const e = ENTRIES.find(x=>x.id===id);
  if(!e) return;
  if(document.getElementById('view-lista').classList.contains('active')){
    posicaoListaAntesDeEditar = { id, scrollY: window.scrollY };
  }
  editandoId = id;

  // Ativa a aba "+ Registro" (sem passar pelo listener genérico das abas).
  document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  document.querySelector('.tab[data-tab="novo"]').classList.add('active');
  document.getElementById('view-novo').classList.add('active');

  if(souAdmin()) document.getElementById('f-cidade').value = e.cidade;
  await atualizarRuasPelaCidade(); // recarrega as ruas da cidade certa antes de escolher a rua
  document.getElementById('f-rua').value = e.ruaId || '';

  document.getElementById('f-servico').value = e.servico || '';
  toggleServicoFields();

  document.getElementById('f-extensao').value = e.extensao || '';
  document.getElementById('f-largura').value = e.largura || '';
  document.getElementById('f-lados').value = e.lados || '1';
  document.getElementById('f-valor').value = e.valor || '';
  document.getElementById('f-equipe').value = e.equipe || '';
  document.getElementById('f-data').value = e.data || hoje();
  document.getElementById('f-obs').value = e.obs || '';

  fotoAntesData = e.fotoAntes || null;
  fotoDepoisData = e.fotoDepois || null;
  fotoAntesMini = null; fotoDepoisMini = null;
  document.getElementById('preview-antes').innerHTML = fotoAntesData ? `<img src="${fotoParaExibir(e,'fotoAntes')}">` : '<span>📷 Antes</span>';
  document.getElementById('preview-depois').innerHTML = fotoDepoisData ? `<img src="${fotoParaExibir(e,'fotoDepois')}">` : '<span>📷 Depois</span>';
  ['f-antes','f-antes-cam','f-depois','f-depois-cam'].forEach(id=>document.getElementById(id).value = '');

  // Na edição também dá pra usar "+ Outro serviço nesta mesma rua": o
  // registro original é atualizado e cada serviço extra vira um registro
  // NOVO com a mesma rua, data, equipe, observações e fotos.
  limparLinhasServico();
  editandoOriginal = e;
  entrarNoModoEdicao();
  window.scrollTo({top:0, behavior:'smooth'});
}

// ------------- Voltar pra lista no MESMO lugar depois de editar -------------
// Ao clicar em Editar, guarda onde a pessoa estava na lista (posição da
// tela e qual registro). Ao salvar ou cancelar, volta pra aba Registros
// exatamente nesse ponto, em vez de voltar pro começo da lista.
let posicaoListaAntesDeEditar = null;

async function voltarParaLista(){
  document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('active', t.dataset.tab === 'lista'));
  document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active', v.id === 'view-lista'));
  await renderLista();
  const pos = posicaoListaAntesDeEditar;
  posicaoListaAntesDeEditar = null;
  if(!pos) return;
  window.scrollTo({ top: pos.scrollY, behavior: 'instant' });
  // Se o registro mudou de lugar na lista (ex: trocou a data), leva até ele.
  const card = document.querySelector('[data-entry-id="' + pos.id + '"]');
  if(card){
    const r = card.getBoundingClientRect();
    if(r.top < 0 || r.bottom > window.innerHeight) card.scrollIntoView({ block: 'center', behavior: 'instant' });
    card.classList.add('entry-destaque');
    setTimeout(()=>card.classList.remove('entry-destaque'), 1600);
  }
}

function entrarNoModoEdicao(){
  document.getElementById('aviso-editando').classList.remove('hidden');
  document.getElementById('btn-salvar').textContent = 'Salvar Alterações';
}

function sairDoModoEdicao(){
  editandoId = null;
  editandoOriginal = null;
  document.getElementById('aviso-editando').classList.add('hidden');
  document.getElementById('btn-salvar').textContent = 'Salvar Registro';
  document.getElementById('btn-add-servico').classList.remove('hidden');
}

function cancelarEdicao(){
  resetForm();
  voltarParaLista();
}

async function salvarRegistro(){
  const cidade = document.getElementById('f-cidade').value.trim();
  const ruaId = document.getElementById('f-rua').value;
  const equipe = document.getElementById('f-equipe').value.trim();
  const data = document.getElementById('f-data').value;
  const obs = document.getElementById('f-obs').value.trim();

  // A linha principal + as linhas extras adicionadas em "+ Outro serviço
  // nesta mesma rua" viram, cada uma, um registro separado — todas com a
  // mesma rua, data, equipe, observações e fotos. Editando, a linha
  // principal atualiza o registro que já existia e as extras viram
  // registros novos.
  const linhas = [lerLinhaServico('f'), ...extrasServico.map(seq=>lerLinhaServico('se'+seq))];

  for(const l of linhas){
    if(!l.servico){
      alert('Selecione o serviço em todas as linhas (ou remova as que não for usar).');
      return;
    }
    if(unidadeDoServico(l.servico) === 'R$' && !l.valor){
      alert('Informe o Valor (R$) do custo mensal fixo para o serviço "' + l.servico + '".');
      return;
    }
  }

  // Rua é obrigatória, exceto quando todo mundo que está sendo salvo é
  // serviço "R$" (ajuda de custo mensal, tipo "Equipe Padrão") — esse não
  // tem local físico, só precisa entrar na Medição da cidade.
  const todosValorFixo = linhas.every(l=>unidadeDoServico(l.servico) === 'R$');
  if(!cidade || (!ruaId && !todosValorFixo) || !data){
    alert('Preencha ao menos Cidade' + (todosValorFixo ? '' : ', Rua') + ' e Data.');
    return;
  }

  const btn = document.getElementById('btn-salvar');
  const editando = !!editandoId;
  btn.disabled = true;
  btn.textContent = editando ? 'Salvando alterações...' : (linhas.length > 1 ? `Salvando ${linhas.length} serviços...` : 'Salvando...');
  try{
    if(editando){
      const l = linhas[0];
      const ruaIdLinha = unidadeDoServico(l.servico) === 'R$' ? '' : ruaId;
      const atualizado = await api('PUT', '/api/entries/' + encodeURIComponent(editandoId), {
        cidade, ruaId: ruaIdLinha, equipe, data, obs,
        servico: l.servico, extensao: l.extensao, largura: l.largura, lados: l.lados, valor: l.valor,
        fotoAntes: fotoAntesData, fotoDepois: fotoDepoisData,
        fotoAntesMini: fotoAntesMini || undefined, fotoDepoisMini: fotoDepoisMini || undefined
      });
      // Serviços extras adicionados na edição: registros novos que
      // aproveitam as fotos do registro (o servidor faz uma cópia delas).
      const extras = linhas.slice(1);
      for(const lx of extras){
        const ruaIdExtra = unidadeDoServico(lx.servico) === 'R$' ? '' : ruaId;
        const semFoto = unidadeDoServico(lx.servico) === 'R$';
        await api('POST', '/api/entries', {
          cidade, ruaId: ruaIdExtra, equipe, data, obs,
          servico: lx.servico, extensao: lx.extensao, largura: lx.largura, lados: lx.lados, valor: lx.valor,
          fotoAntes: semFoto ? null : (atualizado.fotoAntes || null),
          fotoDepois: semFoto ? null : (atualizado.fotoDepois || null),
          fotoAntesMini: semFoto ? undefined : (atualizado.fotoAntesMini || undefined),
          fotoDepoisMini: semFoto ? undefined : (atualizado.fotoDepoisMini || undefined)
        });
      }
      toast(extras.length ? 'Registro atualizado ✓ + ' + extras.length + ' serviço(s) adicionado(s)' : 'Registro atualizado ✓');
    } else {
      for(const l of linhas){
        const ruaIdLinha = unidadeDoServico(l.servico) === 'R$' ? '' : ruaId;
        await api('POST', '/api/entries', {
          cidade, ruaId: ruaIdLinha, equipe, data, obs,
          servico: l.servico, extensao: l.extensao, largura: l.largura, lados: l.lados, valor: l.valor,
          fotoAntes: fotoAntesData, fotoDepois: fotoDepoisData,
          fotoAntesMini: fotoAntesMini || undefined, fotoDepoisMini: fotoDepoisMini || undefined
        });
      }
      toast(linhas.length > 1 ? linhas.length + ' registros salvos ✓' : 'Registro salvo ✓');
    }
    resetForm();
    if(editando) await voltarParaLista();
  }catch(e){
    alert('Não consegui salvar. ' + e.message);
  }finally{
    btn.disabled = false; btn.textContent = editandoId ? 'Salvar Alterações' : 'Salvar Registro';
  }
}

function excluirRegistro(id){
  confirmarAcao('Excluir este registro?', async ()=>{
    try{
      const y = window.scrollY;
      await api('DELETE', '/api/entries/' + encodeURIComponent(id));
      toast('Registro excluído ✓');
      await renderLista();
      window.scrollTo({ top: y, behavior: 'instant' }); // continua no mesmo ponto da lista
    }catch(e){
      alert('Não consegui excluir. ' + e.message);
    }
  });
}

function mesRef(dataStr){
  if(!dataStr) return '';
  const [y,m] = dataStr.split('-');
  const meses = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  return meses[parseInt(m,10)-1] + '/' + y;
}
function mesKey(dataStr){
  if(!dataStr) return '';
  const [y,m] = dataStr.split('-');
  return y+'-'+m;
}

function popularFiltros(){
  const meses = [...new Set(ENTRIES.map(e=>mesKey(e.data)))].sort().reverse();
  const cidadesEntries = [...new Set(ENTRIES.map(e=>e.cidade))].sort((a,b)=>a.localeCompare(b,'pt-BR'));

  const fMes = document.getElementById('filtro-mes');
  const valorMes = fMes.value;
  fMes.innerHTML = '<option value="">Todos os meses</option>' + meses.map(m=>`<option value="${m}">${mesRef(m+'-01')}</option>`).join('');
  if(meses.includes(valorMes)) fMes.value = valorMes;

  const fCidade = document.getElementById('filtro-cidade');
  const valorCidade = fCidade.value;
  fCidade.innerHTML = '<option value="">Todas as cidades</option>' + cidadesEntries.map(c=>`<option value="${c}">${c}</option>`).join('');
  if(cidadesEntries.includes(valorCidade)) fCidade.value = valorCidade;

  // Filtro por tipo de serviço: só lista os serviços que já têm registro
  // lançado (na cidade escolhida, se tiver uma escolhida), em ordem alfabética.
  const fServico = document.getElementById('filtro-servico');
  const valorServico = fServico.value;
  const servicosEntries = [...new Set(ENTRIES.filter(e=>!fCidade.value || e.cidade===fCidade.value).map(e=>e.servico).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'pt-BR'));
  fServico.innerHTML = '<option value="">Todos os serviços</option>' + servicosEntries.map(sv=>`<option value="${sv}">${sv}</option>`).join('');
  if(servicosEntries.includes(valorServico)) fServico.value = valorServico;

  const expMes = document.getElementById('exp-mes');
  expMes.innerHTML = meses.map(m=>`<option value="${m}">${mesRef(m+'-01')}</option>`).join('') || '<option value="">Sem registros</option>';

  const expCidade = document.getElementById('exp-cidade');
  const valorExpCidade = expCidade.value;
  expCidade.innerHTML = '<option value="">Todas as cidades</option>' + cidadesEntries.map(c=>`<option value="${c}">${c}</option>`).join('');
  if(cidadesEntries.includes(valorExpCidade)) expCidade.value = valorExpCidade;
  usarPeriodoExport(); // mantém o mês desabilitado/nota certa se um período já estava escolhido

  popularSelectCidade();
}

// ---- Filtro de período na aba Exportar: mês (padrão) OU um período de
// datas específico, que quando preenchido substitui o mês. ----
function periodoExportAtivo(){
  return !!(document.getElementById('exp-data-inicio').value || document.getElementById('exp-data-fim').value);
}

function usarPeriodoExport(){
  const ativo = periodoExportAtivo();
  document.getElementById('exp-mes').disabled = ativo;
  document.getElementById('exp-periodo-nota').textContent = ativo
    ? 'Usando o período escolhido acima (o mês selecionado foi ignorado). Apague as datas pra voltar a usar o mês.'
    : 'Preencher a data inicial e/ou final substitui o mês escolhido acima.';
}

function limparPeriodoExport(){
  document.getElementById('exp-data-inicio').value = '';
  document.getElementById('exp-data-fim').value = '';
  usarPeriodoExport();
}

// Devolve a função de filtro por data (pro Array.filter) e o texto do
// período pronto pra mostrar nos relatórios, já considerando se tem um
// período específico escolhido ou se é pra usar o mês de referência.
function filtroPeriodoExport(){
  const inicio = document.getElementById('exp-data-inicio').value;
  const fim = document.getElementById('exp-data-fim').value;
  if(inicio || fim){
    const label = inicio && fim
      ? inicio.split('-').reverse().join('/') + ' a ' + fim.split('-').reverse().join('/')
      : inicio
        ? 'A partir de ' + inicio.split('-').reverse().join('/')
        : 'Até ' + fim.split('-').reverse().join('/');
    return { filtro: (e)=>(!inicio || e.data >= inicio) && (!fim || e.data <= fim), label };
  }
  const mes = document.getElementById('exp-mes').value;
  return { filtro: (e)=>!mes || mesKey(e.data) === mes, label: mes ? mesRef(mes+'-01') : 'Todos os períodos' };
}

// Texto curto do período pra usar no nome do arquivo baixado (CSV).
function periodoSlugExport(){
  const inicio = document.getElementById('exp-data-inicio').value;
  const fim = document.getElementById('exp-data-fim').value;
  if(inicio || fim) return (inicio || 'inicio') + '_a_' + (fim || 'fim');
  const mes = document.getElementById('exp-mes').value;
  return mes || 'todos';
}

async function renderLista(){
  await refreshEntries();
  popularFiltros();
  const entries = [...ENTRIES].sort((a,b)=> b.data.localeCompare(a.data) || (b.criadoEm||'').localeCompare(a.criadoEm||''));
  const fMes = document.getElementById('filtro-mes').value;
  const fCidade = document.getElementById('filtro-cidade').value;
  const fServico = document.getElementById('filtro-servico').value;

  document.getElementById('filtro-mes').onchange = renderLista;
  document.getElementById('filtro-cidade').onchange = renderLista;
  document.getElementById('filtro-servico').onchange = renderLista;

  const filtered = entries.filter(e=>
    (!fMes || mesKey(e.data)===fMes) && (!fCidade || e.cidade===fCidade) && (!fServico || e.servico===fServico)
  );

  document.getElementById('st-total').textContent = filtered.length;
  // Só dá pra somar a "medida" quando todos os registros do filtro usam a
  // mesma unidade (m², m ou ha) — misturar unidades num total só não faz
  // sentido, então nesse caso mostramos um rótulo genérico.
  const medidos = filtered.filter(e=>!entryIsValorFixo(e));
  const unidadesPresentes = new Set(medidos.map(e=>e.unidade || 'm²'));
  document.getElementById('st-ext').textContent = medidos.reduce((s,e)=>s+(areaTotal(e)||0),0).toLocaleString('pt-BR');
  document.getElementById('st-ext-label').textContent = unidadesPresentes.size === 1
    ? [...unidadesPresentes][0] + ' medidos no mês'
    : unidadesPresentes.size === 0
      ? 'medidos no mês'
      : 'medidos no mês (unidades variadas)';
  document.getElementById('st-cidades').textContent = new Set(filtered.map(e=>e.cidade)).size;

  const totalValorFixo = filtered.filter(e=>entryIsValorFixo(e)).reduce((s,e)=>s+(parseFloat(e.valor)||0),0);
  const valorBox = document.getElementById('st-valor-box');
  if(totalValorFixo > 0){
    valorBox.style.display = '';
    document.getElementById('st-valor').textContent = formatMoeda(totalValorFixo);
  } else {
    valorBox.style.display = 'none';
  }

  const container = document.getElementById('lista-registros');
  if(filtered.length===0){
    container.innerHTML = (fMes || fCidade || fServico)
      ? '<div class="empty">Nenhum registro com esse filtro.</div>'
      : '<div class="empty">Nenhum registro ainda.<br>Vá em "+ Registro" para adicionar o primeiro.</div>';
    return;
  }
  container.innerHTML = filtered.map(e=>`
    <div class="entry" data-entry-id="${e.id}">
      <div class="entry-top">
        <div>
          <div class="entry-title">${enderecoCompleto(e)}</div>
          <div class="entry-sub">${e.cidade} · ${e.data.split('-').reverse().join('/')}${e.criadoPor?' · lançado por '+e.criadoPor:''}</div>
          <span class="badge">${e.servico}</span>
        </div>
      </div>
      <div class="entry-sub" style="margin-top:8px;">${formatMedida(e)?formatMedida(e)+' · ':''}${e.equipe||''}</div>
      ${e.obs?`<div class="entry-sub" style="margin-top:4px;">${e.obs}</div>`:''}
      ${(e.fotoAntes||e.fotoDepois)?`<div class="entry-photos">
        <figure>
          ${e.fotoAntes?`<a class="foto-box" href="${e.fotoAntes}" target="_blank" rel="noopener"><img src="${fotoParaExibir(e,'fotoAntes')}" loading="lazy" alt="Antes"></a>`:'<div class="foto-box vazia">Sem foto</div>'}
          <figcaption>ANTES</figcaption>
        </figure>
        <figure>
          ${e.fotoDepois?`<a class="foto-box" href="${e.fotoDepois}" target="_blank" rel="noopener"><img src="${fotoParaExibir(e,'fotoDepois')}" loading="lazy" alt="Depois"></a>`:'<div class="foto-box vazia">Sem foto</div>'}
          <figcaption>DEPOIS</figcaption>
        </figure>
      </div>`:''}
      ${(souAdmin() || e.unidade !== 'R$') ? `
      <div class="entry-actions">
        <button class="edit" onclick="editarRegistro('${e.id}')">Editar</button>
        <button class="del" onclick="excluirRegistro('${e.id}')">Excluir</button>
      </div>
      ` : ''}
    </div>
  `).join('');
}

// Quantidade medida do registro, na unidade do próprio serviço (denormalizada
// no registro): "m" é só Extensão x Lados (sem largura, ex: meio-fio);
// "m²" é Extensão x Largura x Lados; "ha" é a mesma conta de área, convertida
// de m² para hectare (1 ha = 10.000 m²).
function areaTotal(e){
  const ext = parseFloat(e.extensao);
  const larg = parseFloat(e.largura);
  const lados = parseFloat(e.lados) || 1;
  const unidade = e.unidade || 'm²';
  if(unidade === 'm'){
    if(!ext) return null;
    return ext * lados;
  }
  if(!ext || !larg) return null;
  const areaM2 = ext * larg * lados;
  return unidade === 'ha' ? areaM2 / 10000 : areaM2;
}

function formatMoeda(v){
  return (parseFloat(v)||0).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
}

function formatMedida(e){
  if(entryIsValorFixo(e)){
    return e.valor ? 'Custo mensal fixo: ' + formatMoeda(e.valor) : '';
  }
  if(!e.extensao) return '';
  let parts = [e.extensao + ' m'];
  if(e.largura) parts.push(e.largura + ' m largura');
  parts.push((e.lados||1) + ' lado(s)');
  let s = parts.join(' × ');
  const area = areaTotal(e);
  if(area !== null) s += ' = ' + area.toLocaleString('pt-BR') + ' ' + (e.unidade || 'm²') + ' medidos';
  return s;
}

// ------------------------------- Metas ------------------------------------
function weekRangeFromDate(dataStr){
  const d = new Date(dataStr + 'T00:00:00Z');
  const dayNum = (d.getUTCDay() + 6) % 7;
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - dayNum);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  const fmt = x => x.toISOString().slice(0,10);
  return { inicio: fmt(monday), fim: fmt(sunday) };
}
function formatPeriodoSemana(inicio, fim){
  const fmt = s => s.split('-').reverse().join('/');
  return fmt(inicio) + ' a ' + fmt(fim);
}
// Período da meta de cada cidade (ver /api/metas/periodo no servidor):
// semanal (começando num dia da semana), mensal (começando num dia do mês)
// ou datas específicas. PERIODO_META guarda o da cidade escolhida.
let PERIODO_META = { tipo: 'semanal', diaSemana: 1 };

function _dataUTC(s){ return new Date(s + 'T00:00:00Z'); }
function _fmtISO(d){ return d.toISOString().slice(0,10); }
function _addDias(s, n){ const d = _dataUTC(s); d.setUTCDate(d.getUTCDate() + n); return _fmtISO(d); }
function _ultimoDiaMes(ano, mes0){ return new Date(Date.UTC(ano, mes0 + 1, 0)).getUTCDate(); }
// Início do período mensal no mês (ano, mes0) — se o dia escolhido não
// existe naquele mês (ex: dia 31 em setembro), usa o último dia do mês.
function _inicioMensal(ano, mes0, dia){
  while(mes0 < 0){ mes0 += 12; ano--; }
  while(mes0 > 11){ mes0 -= 12; ano++; }
  return _fmtISO(new Date(Date.UTC(ano, mes0, Math.min(dia, _ultimoDiaMes(ano, mes0)))));
}

// Devolve { inicio, fim } do período da meta que contém o dia `dataStr`.
function periodoDaMeta(cfg, dataStr){
  cfg = cfg || { tipo:'semanal', diaSemana:1 };
  if(cfg.tipo === 'datas' && cfg.inicio && cfg.fim) return { inicio: cfg.inicio, fim: cfg.fim };
  const d = _dataUTC(dataStr);
  if(cfg.tipo === 'mensal'){
    const dia = cfg.diaInicio || 1;
    let ano = d.getUTCFullYear(), mes0 = d.getUTCMonth();
    let inicio = _inicioMensal(ano, mes0, dia);
    if(dataStr < inicio){ mes0--; inicio = _inicioMensal(ano, mes0, dia); }
    const proximo = _inicioMensal(ano, mes0 + 1, dia);
    return { inicio, fim: _addDias(proximo, -1) };
  }
  // semanal
  const diaSemana = (cfg.diaSemana === undefined || cfg.diaSemana === null) ? 1 : cfg.diaSemana;
  const volta = (d.getUTCDay() - diaSemana + 7) % 7;
  const inicio = _addDias(dataStr, -volta);
  return { inicio, fim: _addDias(inicio, 6) };
}

function formatPeriodoSemana(inicio, fim){
  const fmt = s => s.split('-').reverse().join('/');
  return fmt(inicio) + ' a ' + fmt(fim);
}

function mudarPeriodoMeta(delta){
  const input = document.getElementById('metas-data');
  const { inicio, fim } = periodoDaMeta(PERIODO_META, input.value || hoje());
  input.value = delta < 0 ? _addDias(inicio, -1) : _addDias(fim, 1);
  renderMetas();
}

function nomeTipoPeriodo(cfg){
  if(cfg.tipo === 'mensal') return 'Período mensal (a partir de todo dia ' + (cfg.diaInicio||1) + ')';
  if(cfg.tipo === 'datas') return 'Período fixo';
  const dias = ['domingo','segunda','terça','quarta','quinta','sexta','sábado'];
  return 'Semana (' + dias[cfg.diaSemana ?? 1] + ' a ' + dias[((cfg.diaSemana ?? 1) + 6) % 7] + ')';
}

function mostrarCamposPeriodoMeta(){
  const tipo = document.getElementById('mp-tipo').value;
  document.getElementById('mp-grp-semanal').classList.toggle('hidden', tipo !== 'semanal');
  document.getElementById('mp-grp-mensal').classList.toggle('hidden', tipo !== 'mensal');
  document.getElementById('mp-grp-datas').classList.toggle('hidden', tipo !== 'datas');
}

function preencherConfigPeriodoMeta(){
  const box = document.getElementById('metas-periodo-config');
  box.classList.toggle('hidden', !souAdmin());
  const cfg = PERIODO_META;
  document.getElementById('mp-tipo').value = cfg.tipo;
  document.getElementById('mp-dia-semana').value = String(cfg.diaSemana ?? 1);
  document.getElementById('mp-dia-inicio').value = cfg.diaInicio || '';
  document.getElementById('mp-inicio').value = cfg.inicio || '';
  document.getElementById('mp-fim').value = cfg.fim || '';
  mostrarCamposPeriodoMeta();
}

async function salvarPeriodoMeta(){
  const cidade = document.getElementById('metas-cidade').value;
  if(!cidade) return;
  const tipo = document.getElementById('mp-tipo').value;
  const corpo = { cidade, tipo };
  if(tipo === 'semanal') corpo.diaSemana = parseInt(document.getElementById('mp-dia-semana').value, 10);
  if(tipo === 'mensal'){
    const dia = parseInt(document.getElementById('mp-dia-inicio').value, 10);
    if(!(dia >= 1 && dia <= 31)){ alert('Informe o dia em que o período começa (de 1 a 31).'); return; }
    corpo.diaInicio = dia;
  }
  if(tipo === 'datas'){
    corpo.inicio = document.getElementById('mp-inicio').value;
    corpo.fim = document.getElementById('mp-fim').value;
    if(!corpo.inicio || !corpo.fim){ alert('Informe a data inicial e a data final.'); return; }
    if(corpo.fim < corpo.inicio){ alert('A data final não pode ser antes da data inicial.'); return; }
  }
  try{
    PERIODO_META = await api('PUT', '/api/metas/periodo', corpo);
    // Mostra o período que contém hoje (ou o período fixo escolhido)
    document.getElementById('metas-data').value = tipo === 'datas' ? corpo.inicio : hoje();
    toast('Período da meta salvo ✓');
  }catch(e){
    alert('Não consegui salvar o período. ' + e.message);
  }
  renderMetas();
}

// Cada cidade tem seu próprio conjunto de metas. O administrador escolhe
// qual cidade quer ver/editar; o encarregado só tem a própria cidade (fixa).
function popularSelectMetaCidade(){
  const sel = document.getElementById('metas-cidade');
  if(souAdmin()){
    const atual = sel.value;
    if(CIDADES.length === 0){
      sel.innerHTML = '<option value="">Nenhuma cidade cadastrada</option>';
      sel.disabled = true;
    } else {
      sel.innerHTML = CIDADES.map(c=>`<option value="${c.nome}">${c.nome}</option>`).join('');
      sel.disabled = false;
      if(CIDADES.some(c=>c.nome===atual)) sel.value = atual;
    }
  } else {
    const nome = CURRENT_USER.cidadeNome || '';
    sel.innerHTML = nome ? `<option value="${nome}">${nome}</option>` : '<option value="">Nenhuma cidade atribuída</option>';
    sel.value = nome;
    sel.disabled = true;
  }
}

async function salvarMeta(servico, valor){
  const cidade = document.getElementById('metas-cidade').value;
  if(!cidade) return;
  try{
    METAS = await api('PUT', '/api/metas', { cidade, servico, valor });
  }catch(e){
    alert('Não consegui salvar a meta. ' + e.message);
  }
  renderMetas();
}

async function renderMetas(){
  const tarefas = [refreshEntries(), refreshServicos()];
  if(souAdmin()) tarefas.push(refreshCidades());
  await Promise.all(tarefas);
  popularSelectMetaCidade();
  const cidadeAtual = document.getElementById('metas-cidade').value;

  if(!cidadeAtual){
    METAS = {};
    document.getElementById('metas-periodo-config').classList.add('hidden');
    document.getElementById('metas-lista').innerHTML = '<div class="empty">'+(souAdmin() ? 'Cadastre uma cidade na aba "Cidades" para definir metas.' : 'Você ainda não tem uma cidade atribuída. Fale com o administrador.')+'</div>';
    return;
  }
  const [metas, periodo] = await Promise.all([
    api('GET', '/api/metas?cidade=' + encodeURIComponent(cidadeAtual)),
    api('GET', '/api/metas/periodo?cidade=' + encodeURIComponent(cidadeAtual)),
  ]);
  METAS = metas;
  // Trocou de cidade (ou o tipo de período mudou)? Volta pro período de hoje.
  const dataInput = document.getElementById('metas-data');
  const chavePeriodo = cidadeAtual + '|' + JSON.stringify(periodo);
  if(renderMetas._chave !== chavePeriodo){
    dataInput.value = periodo.tipo === 'datas' ? periodo.inicio : hoje();
    renderMetas._chave = chavePeriodo;
  }
  PERIODO_META = periodo;
  if(!dataInput.value) dataInput.value = hoje();
  preencherConfigPeriodoMeta();
  const { inicio, fim } = periodoDaMeta(PERIODO_META, dataInput.value);
  const fixo = PERIODO_META.tipo === 'datas';
  document.getElementById('metas-nav').classList.toggle('hidden', fixo);
  document.getElementById('metas-periodo').textContent = nomeTipoPeriodo(PERIODO_META) + ': ' + formatPeriodoSemana(inicio, fim);
  const rotuloPeriodo = PERIODO_META.tipo === 'mensal' ? 'mensal' : (fixo ? 'do período' : 'semanal');

  const entries = ENTRIES.filter(e => e.data >= inicio && e.data <= fim && e.cidade === cidadeAtual);

  if(SERVICOS.length === 0){
    document.getElementById('metas-lista').innerHTML = '<div class="empty">Nenhum serviço cadastrado ainda.<br>Cadastre na aba "Serviços" para acompanhar metas.</div>';
    return;
  }

  document.getElementById('metas-lista').innerHTML = SERVICOS.map(s=>{
    const servico = s.nome;
    const unidade = s.unidade;
    const isValorFixo = unidade === 'R$';
    const feitos = entries.filter(e => e.servico === servico);
    const quantidade = isValorFixo
      ? feitos.reduce((sum,e)=>sum+(parseFloat(e.valor)||0), 0)
      : feitos.reduce((sum,e)=>sum+(areaTotal(e)||0), 0);
    const metaVal = METAS[servico] || 0;
    const pct = metaVal > 0 ? Math.min(100, (quantidade/metaVal)*100) : 0;
    const atingiu = metaVal > 0 && quantidade >= metaVal;
    const quantFmt = isValorFixo ? formatMoeda(quantidade) : quantidade.toLocaleString('pt-BR') + ' ' + unidade;
    const metaFmt = isValorFixo ? formatMoeda(metaVal) : metaVal.toLocaleString('pt-BR') + ' ' + unidade;

    return `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <b>${servico}</b>
        ${atingiu ? '<span class="badge">✓ meta atingida</span>' : ''}
      </div>
      ${metaVal > 0 ? `
        <div class="meta-bar-bg"><div class="meta-bar-fill" style="width:${pct}%;${atingiu?'background:var(--accent)':''}"></div></div>
        <div class="entry-sub">${quantFmt} de ${metaFmt} (${pct.toFixed(0)}%)</div>
      ` : `
        <div class="entry-sub" style="margin-top:8px;">Feito no período: ${quantFmt} · nenhuma meta definida</div>
      `}
      ${souAdmin() ? `
      <label style="margin-top:10px;">Meta ${rotuloPeriodo} (${unidade})</label>
      <input type="number" min="0" step="${isValorFixo?'0.01':'1'}" value="${metaVal || ''}" placeholder="${isValorFixo?'Ex: 1500':'Ex: 3000'}" onchange="salvarMeta('${servico}', this.value)">
      ` : ''}
    </div>`;
  }).join('');
}

// ------------------------------ Cidades ------------------------------------
async function adicionarCidade(){
  const input = document.getElementById('nova-cidade');
  const nome = input.value.trim();
  if(!nome) return;
  const contrato = document.getElementById('nova-cidade-contrato').value.trim();
  const responsavel = document.getElementById('nova-cidade-responsavel').value.trim();
  const telefone = document.getElementById('nova-cidade-telefone').value.trim();
  try{
    CIDADES = await api('POST', '/api/cidades', { nome, contrato, responsavel, telefone });
    input.value = '';
    document.getElementById('nova-cidade-contrato').value = '';
    document.getElementById('nova-cidade-responsavel').value = '';
    document.getElementById('nova-cidade-telefone').value = '';
    cidadeSelecionadaId = CIDADES.length ? CIDADES[CIDADES.length-1].id : null; // mostra a cidade recém-criada
    await renderCidades();
    popularSelectCidade();
    toast('Cidade adicionada ✓');
  }catch(e){
    toast(e.message || 'Não consegui adicionar a cidade.');
  }
}

// Salva a edição de um campo (contrato/responsável/telefone) direto na lista.
async function atualizarCidade(id, campo, valor){
  try{
    CIDADES = await api('PUT', '/api/cidades/' + encodeURIComponent(id), { [campo]: valor });
    toast('Salvo ✓');
  }catch(e){
    toast(e.message || 'Não consegui salvar.');
  }
}

function removerCidade(id, nome){
  confirmarAcao('Remover "'+nome+'" da lista de cidades cadastradas? Os registros já salvos com essa cidade não são apagados.', async ()=>{
    CIDADES = await api('DELETE', '/api/cidades/' + encodeURIComponent(id));
    await renderCidades();
    popularSelectCidade();
  });
}

function formatDataHora(iso){
  if(!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR');
}

function renderDocumentosCidade(c){
  const docs = c.documentos || [];
  const lista = docs.length===0
    ? '<div class="entry-sub" style="margin:4px 0 8px;">Nenhum documento anexado ainda.</div>'
    : docs.map(d=>`
      <div class="entry" style="padding:10px 12px;margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div>
            <span class="badge" style="margin-top:0;">${d.tipo==='aditivo'?'Aditivo':'Contrato'}</span>
            <div style="font-size:13px;font-weight:700;margin-top:4px;">${d.titulo || (d.tipo==='aditivo'?'Aditivo de contrato':'Contrato')}</div>
            <div class="entry-sub">${formatDataHora(d.criadoEm)}${d.criadoPor?' · anexado por '+d.criadoPor:''}</div>
          </div>
          <div style="display:flex;gap:6px;flex:none;">
            <a href="${d.url}" target="_blank" rel="noopener" style="display:inline-block;padding:8px 10px;font-size:12px;border-radius:7px;border:1px solid var(--border);background:#fff;color:var(--text);font-weight:700;text-decoration:none;">Ver</a>
            <button onclick="removerDocumento('${c.id}','${d.id}')" style="padding:8px 10px;font-size:12px;border-radius:7px;border:1px solid #F1D1CC;background:#fff;color:var(--danger);font-weight:700;">Remover</button>
          </div>
        </div>
      </div>
    `).join('');

  return `
    <label style="margin-top:14px;">Documentos (Contrato e Aditivos)</label>
    ${lista}
    <div class="row2" style="margin-top:4px;">
      <div>
        <select id="doc-tipo-${c.id}">
          <option value="contrato">Contrato</option>
          <option value="aditivo">Aditivo de contrato</option>
        </select>
      </div>
      <div>
        <input type="text" id="doc-titulo-${c.id}" placeholder="Título (opcional)">
      </div>
    </div>
    <input type="file" accept="application/pdf,image/*" id="doc-arquivo-${c.id}" style="margin-top:8px;">
    <button class="btn btn-outline" style="margin-top:8px;" onclick="anexarDocumento('${c.id}')">📎 Anexar</button>
  `;
}

// ------------- Padrão de escrita dos nomes de rua -------------
// Primeira letra de cada palavra maiúscula e o resto minúsculo, menos as
// ligações "de, da, do, das, dos, e" (que ficam minúsculas, a não ser no
// começo). Abreviações com ponto (Dr., D., V.) e números romanos (II, IV)
// ficam como devem. Ex: "RUA DAS rosas" → "Rua das Rosas",
// "rua dr. vicente dalle" → "Rua Dr. Vicente Dalle".
const LIGACOES_NOME_RUA = ['de','da','do','das','dos','e','di','du'];
function padronizarNomeRua(nome){
  const palavras = String(nome || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  return palavras.map((p, i) => {
    const min = p.toLocaleLowerCase('pt-BR');
    if(i > 0 && LIGACOES_NOME_RUA.includes(min)) return min;
    if(/^(i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii)$/i.test(p) && i > 0) return p.toUpperCase();
    return min.charAt(0).toLocaleUpperCase('pt-BR') + min.slice(1);
  }).join(' ');
}
// Chave pra comparar se duas ruas são a mesma: sem acento, sem diferença de
// maiúscula/minúscula, sem pontuação e espaços extras ("Rua São José" =
// "rua sao jose" = "RUA SÃO  JOSÉ").
function chaveNomeRua(nome){
  return String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[.,;:'"´`]/g, '').replace(/\s+/g, ' ').trim();
}

function renderRuasCidade(c, ruas){
  const semRuas = ruas.length === 0;
  const options = semRuas
    ? '<option value="">Nenhuma rua cadastrada</option>'
    : ruas.map(r=>`<option value="${r.id}" data-nome="${r.nome.replace(/"/g,'&quot;')}">${r.nome}${r.bairro?' - '+r.bairro:''}${r.numero?' (nº '+r.numero+')':''}</option>`).join('');

  return `
    <label style="margin-top:14px;">Ruas cadastradas</label>
    <select id="rua-select-${c.id}" ${semRuas?'disabled':''}>${options}</select>
    <button onclick="removerRuaSelecionada('${c.id}')" ${semRuas?'disabled':''} style="width:100%;padding:11px;border-radius:9px;border:1px solid #F1D1CC;background:#fff;color:var(--danger);font-weight:700;margin-top:8px;cursor:pointer;">Remover rua selecionada</button>

    <div class="row2" style="margin-top:14px;">
      <div>
        <input type="text" id="rua-nome-${c.id}" placeholder="Nome da rua">
      </div>
      <div>
        <input type="text" id="rua-numero-${c.id}" placeholder="Número (opcional)">
      </div>
    </div>
    <input type="text" id="rua-bairro-${c.id}" placeholder="Bairro (opcional)" style="margin-top:8px;" onkeydown="if(event.key==='Enter'){event.preventDefault();adicionarRua('${c.id}');}">
    <button class="btn btn-outline" style="margin-top:8px;" onclick="adicionarRua('${c.id}')">+ Adicionar rua</button>

    <label style="margin-top:18px;">Adicionar várias ruas de uma vez</label>
    <textarea id="ruas-lote-${c.id}" rows="6" placeholder="Cole aqui a lista de ruas, uma por linha. Ex:&#10;Rua São José&#10;Avenida Brasil&#10;Praça da Matriz"></textarea>
    <button class="btn btn-outline" style="margin-top:8px;" onclick="adicionarRuasEmLote('${c.id}')">+ Adicionar todas as ruas da lista</button>
    <div class="note" style="margin-top:6px;">O app arruma a escrita sozinho (primeira letra de cada palavra maiúscula, "de/da/do/das/dos" minúsculos) e não cadastra de novo rua que já existe nesta cidade nem rua repetida na lista — mesmo se estiver escrita com ou sem acento, maiúscula ou minúscula.</div>
    <div class="note" style="margin-top:6px;">As ruas cadastradas aqui aparecem para o encarregado escolher em "+ Registro" — ele só seleciona, não digita, para manter a lista padronizada.</div>
  `;
}

async function adicionarRua(cidadeId){
  const nomeInput = document.getElementById('rua-nome-'+cidadeId);
  const numeroInput = document.getElementById('rua-numero-'+cidadeId);
  const bairroInput = document.getElementById('rua-bairro-'+cidadeId);
  const nome = padronizarNomeRua(nomeInput.value);
  if(!nome){ toast('Informe o nome da rua.'); return; }
  const numero = numeroInput.value.trim();
  const bairro = padronizarNomeRua(bairroInput.value);
  // Não deixa cadastrar a mesma rua duas vezes na cidade (mesmo nome e número)
  try{
    const existentes = await api('GET', '/api/ruas?cidadeId=' + encodeURIComponent(cidadeId));
    const dup = existentes.find(r => chaveNomeRua(r.nome) === chaveNomeRua(nome) && chaveNomeRua(r.numero) === chaveNomeRua(numero));
    if(dup){ toast('A rua "' + dup.nome + '" já está cadastrada nesta cidade.'); return; }
  }catch(e){ /* se não conseguir conferir, o servidor confere de novo */ }
  try{
    await api('POST', '/api/ruas', { cidadeId, nome, numero, bairro });
    nomeInput.value=''; numeroInput.value=''; bairroInput.value='';
    await renderCidades();
    toast('Rua adicionada ✓');
  }catch(e){
    toast(e.message || 'Não consegui adicionar a rua.');
  }
}

async function adicionarRuasEmLote(cidadeId){
  const campo = document.getElementById('ruas-lote-' + cidadeId);
  const linhas = campo.value.split(/\r?\n/).map(l => padronizarNomeRua(l.replace(/^[\s\-•*]+/, ''))).filter(Boolean);
  if(linhas.length === 0){ toast('Cole a lista de ruas, uma por linha.'); return; }
  let existentes = [];
  try{ existentes = await api('GET', '/api/ruas?cidadeId=' + encodeURIComponent(cidadeId)); }catch(e){}
  const chavesExistentes = new Set(existentes.map(r => chaveNomeRua(r.nome)));
  const vistas = new Set();
  const novas = [], jaExistiam = [], repetidasNaLista = [];
  for(const nome of linhas){
    const k = chaveNomeRua(nome);
    if(chavesExistentes.has(k)) jaExistiam.push(nome);
    else if(vistas.has(k)) repetidasNaLista.push(nome);
    else { vistas.add(k); novas.push(nome); }
  }
  const cidade = (CIDADES.find(c => c.id === cidadeId) || {}).nome || 'esta cidade';
  if(novas.length === 0){
    alert('Nenhuma rua nova pra cadastrar em ' + cidade + ': todas as ' + linhas.length + ' da lista já estão cadastradas (ou repetidas na própria lista).');
    return;
  }
  let msg = 'Cadastrar ' + novas.length + ' rua(s) nova(s) em ' + cidade + '?';
  if(jaExistiam.length) msg += '\n\n' + jaExistiam.length + ' já estavam cadastradas e serão ignoradas:\n• ' + jaExistiam.slice(0, 8).join('\n• ') + (jaExistiam.length > 8 ? '\n• ... e mais ' + (jaExistiam.length - 8) : '');
  if(repetidasNaLista.length) msg += '\n\n' + repetidasNaLista.length + ' estavam repetidas na lista (entram só uma vez):\n• ' + repetidasNaLista.slice(0, 8).join('\n• ');
  confirmarAcao(msg, async () => {
    try{
      const r = await api('POST', '/api/ruas/lote', { cidadeId, nomes: novas });
      campo.value = '';
      await renderCidades();
      toast(r.adicionadas.length + ' rua(s) cadastrada(s) ✓' + (r.jaExistiam.length ? ' — ' + r.jaExistiam.length + ' já existiam' : ''));
    }catch(e){
      alert('Não consegui cadastrar as ruas. ' + (e.message || ''));
    }
  }, { textoBotao: 'Cadastrar', corBotao: 'var(--primary)' });
}

function removerRua(cidadeId, ruaId, nome){
  confirmarAcao('Remover a rua "'+nome+'" da lista? Registros já salvos com essa rua não são apagados.', async ()=>{
    try{
      await api('DELETE', '/api/ruas/' + encodeURIComponent(ruaId));
      await renderCidades();
    }catch(e){
      toast(e.message || 'Não consegui remover a rua.');
    }
  });
}

function removerRuaSelecionada(cidadeId){
  const sel = document.getElementById('rua-select-'+cidadeId);
  const ruaId = sel.value;
  if(!ruaId) return;
  const nome = sel.options[sel.selectedIndex].dataset.nome || sel.options[sel.selectedIndex].text;
  removerRua(cidadeId, ruaId, nome);
}

let cidadeSelecionadaId = null; // cidade em foco na aba Cidades (escolhida no select)

function selecionarCidade(id){
  cidadeSelecionadaId = id;
  renderCidades();
}

function removerCidadeSelecionada(){
  const c = CIDADES.find(x=>x.id===cidadeSelecionadaId);
  if(!c) return;
  removerCidade(c.id, c.nome);
}

async function renderCidades(){
  await refreshCidades();
  let todasRuas = [];
  try{ todasRuas = await api('GET', '/api/ruas'); }catch(e){ todasRuas = []; }
  const container = document.getElementById('cidades-lista');
  if(CIDADES.length===0){
    cidadeSelecionadaId = null;
    container.innerHTML = '<div class="empty">Nenhuma cidade cadastrada ainda.<br>Adicione acima as cidades onde a empresa atua.</div>';
    return;
  }
  if(!cidadeSelecionadaId || !CIDADES.some(c=>c.id===cidadeSelecionadaId)){
    cidadeSelecionadaId = CIDADES[0].id;
  }
  const opcoesCidade = CIDADES.map(c=>`<option value="${c.id}" ${c.id===cidadeSelecionadaId?'selected':''}>${c.nome}</option>`).join('');
  const c = CIDADES.find(x=>x.id===cidadeSelecionadaId);
  const ruasDaCidade = todasRuas.filter(r=>r.cidadeId===c.id);

  container.innerHTML = `
    <div class="card">
      <label>Cidades cadastradas</label>
      <select id="cidade-select" onchange="selecionarCidade(this.value)">${opcoesCidade}</select>
      <button onclick="removerCidadeSelecionada()" style="width:100%;padding:11px;border-radius:9px;border:1px solid #F1D1CC;background:#fff;color:var(--danger);font-weight:700;margin-top:8px;cursor:pointer;">Remover cidade selecionada</button>
    </div>
    <div class="entry">
      <div class="entry-top">
        <div class="entry-title">${c.nome}</div>
      </div>
      <label style="margin-top:10px;">Contrato / Nº processo</label>
      <input type="text" value="${c.contrato||''}" placeholder="Ex: Contrato 012/2026" onchange="atualizarCidade('${c.id}','contrato',this.value)">
      <label>Responsável / encarregado fixo</label>
      <input type="text" value="${c.responsavel||''}" placeholder="Ex: Carlos" onchange="atualizarCidade('${c.id}','responsavel',this.value)">
      <label>Telefone de contato</label>
      <input type="text" value="${c.telefone||''}" placeholder="Ex: (11) 98888-7777" onchange="atualizarCidade('${c.id}','telefone',this.value)">
      ${renderDocumentosCidade(c)}
      ${renderRuasCidade(c, ruasDaCidade)}
    </div>
  `;
}

async function anexarDocumento(cidadeId){
  const tipoSel = document.getElementById('doc-tipo-'+cidadeId);
  const tituloInput = document.getElementById('doc-titulo-'+cidadeId);
  const fileInput = document.getElementById('doc-arquivo-'+cidadeId);
  const file = fileInput.files[0];
  if(!file){ toast('Escolha um arquivo (PDF ou imagem) para anexar.'); return; }
  const tipo = tipoSel.value;
  const titulo = tituloInput.value.trim();
  const reader = new FileReader();
  reader.onload = async (e)=>{
    try{
      CIDADES = await api('POST', '/api/cidades/'+encodeURIComponent(cidadeId)+'/documentos', {
        tipo, titulo, nomeArquivo: file.name, arquivo: e.target.result
      });
      toast('Documento anexado ✓');
      await renderCidades();
    }catch(err){
      toast(err.message || 'Não consegui anexar o documento.');
    }
  };
  reader.readAsDataURL(file);
}

function removerDocumento(cidadeId, docId){
  confirmarAcao('Remover este documento? Essa ação não pode ser desfeita.', async ()=>{
    try{
      CIDADES = await api('DELETE', '/api/cidades/'+encodeURIComponent(cidadeId)+'/documentos/'+encodeURIComponent(docId));
      await renderCidades();
    }catch(e){
      toast(e.message || 'Não consegui remover o documento.');
    }
  });
}

// ------------------------------ Serviços ------------------------------------
// A aba Serviços agora é organizada por CIDADE, não por serviço: cada cidade
// tem seu próprio contrato, então o mesmo serviço pode custar um valor
// diferente (ou nem existir) em cada cidade. O admin escolhe a cidade e
// cadastra ali o valor de cada serviço que ela usa — serviço sem valor
// cadastrado numa cidade simplesmente não aparece pra lançar registro lá
// (ver servicoDisponivelNaCidade()).
let cidadeServicosSelId = null; // cidade em foco na aba Serviços (escolhida no select)

function selecionarCidadeServicos(id){
  cidadeServicosSelId = id;
  renderServicos();
}

async function adicionarServico(){
  const nomeInput = document.getElementById('novo-servico-nome');
  const nome = nomeInput.value.trim();
  if(!nome) return;
  const unidade = document.getElementById('novo-servico-unidade').value;
  try{
    SERVICOS = await api('POST', '/api/servicos', { nome, unidade });
    nomeInput.value = '';
    await renderServicos();
    popularSelectServico();
    toast('Serviço adicionado ✓ — agora cadastre o valor dele em cada cidade que vai usá-lo, logo abaixo.');
  }catch(e){
    toast(e.message || 'Não consegui adicionar o serviço.');
  }
}

async function atualizarServicoUnidade(id, unidade){
  try{
    SERVICOS = await api('PUT', '/api/servicos/' + encodeURIComponent(id), { unidade });
    toast('Salvo ✓');
    popularSelectServico();
    await renderServicos();
  }catch(e){
    toast(e.message || 'Não consegui salvar.');
  }
}

// Valor específico de um serviço numa cidade — é o único valor que existe
// agora (não tem mais "valor padrão" geral); em branco = a cidade não usa
// esse serviço, e ele some do "+ Registro" pra quem lança nessa cidade.
async function salvarPrecoCidade(servicoId, cidadeId){
  const input = document.getElementById('preco-'+servicoId+'-'+cidadeId);
  const valor = input.value;
  try{
    SERVICOS = await api('PUT', '/api/servicos/' + encodeURIComponent(servicoId), { precoCidadeId: cidadeId, precoValor: valor });
    toast(valor === '' ? 'Serviço removido dessa cidade ✓' : 'Valor salvo ✓');
    popularSelectServico();
  }catch(e){
    toast(e.message || 'Não consegui salvar o valor dessa cidade.');
  }
}

function removerServico(id, nome){
  confirmarAcao('Remover "'+nome+'" da lista de serviços (de todas as cidades)? Registros já salvos com esse serviço não são apagados, mas a meta definida para ele será removida.', async ()=>{
    try{
      SERVICOS = await api('DELETE', '/api/servicos/' + encodeURIComponent(id));
      await renderServicos();
      popularSelectServico();
    }catch(e){
      toast(e.message || 'Não consegui remover o serviço.');
    }
  });
}

async function renderServicos(){
  await refreshServicos();
  await refreshCidades();
  const container = document.getElementById('servicos-lista');

  if(CIDADES.length === 0){
    container.innerHTML = '<div class="empty">Cadastre uma cidade na aba "Cidades" primeiro — cada serviço tem um valor por cidade, então é preciso ter ao menos uma cidade cadastrada.</div>';
    return;
  }
  if(!cidadeServicosSelId || !CIDADES.some(c=>c.id===cidadeServicosSelId)){
    cidadeServicosSelId = CIDADES[0].id;
  }
  const cidadeSel = CIDADES.find(c=>c.id===cidadeServicosSelId);
  const opcoesCidade = CIDADES.map(c=>`<option value="${c.id}" ${c.id===cidadeServicosSelId?'selected':''}>${c.nome}</option>`).join('');

  const blocoValoresPorCidade = SERVICOS.length === 0
    ? '<div class="note">Nenhum serviço cadastrado ainda — adicione um acima primeiro.</div>'
    : SERVICOS.map(s=>{
        const valorAtual = (s.precosPorCidade && s.precosPorCidade[cidadeSel.id] !== undefined && s.precosPorCidade[cidadeSel.id] !== null) ? s.precosPorCidade[cidadeSel.id] : '';
        return `
        <div style="display:flex;gap:8px;align-items:center;margin-top:10px;border-top:1px solid #E2E5EA;padding-top:10px;">
          <div style="flex:1;">
            <div style="font-weight:700;">${s.nome}</div>
            <div style="font-size:12px;color:#6B7280;">${s.unidade === 'R$' ? 'valor fixo mensal' : 'valor por ' + s.unidade}</div>
          </div>
          <input type="number" step="0.01" min="0" style="width:110px;margin:0;" id="preco-${s.id}-${cidadeSel.id}" value="${valorAtual}" placeholder="sem valor">
          <button class="btn btn-outline" style="width:auto;margin:0;padding:9px 12px;font-size:12.5px;" onclick="salvarPrecoCidade('${s.id}','${cidadeSel.id}')">Salvar</button>
        </div>`;
      }).join('');

  const listaTodosServicos = SERVICOS.length === 0 ? '' : `
    <div class="card">
      <label>Todos os serviços cadastrados</label>
      <div class="note">Aqui é só o cadastro geral (nome e unidade) — o valor de cada um é definido por cidade, no bloco acima.</div>
      ${SERVICOS.map(s=>`
        <div style="margin-top:10px;border-top:1px solid #E2E5EA;padding-top:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span style="font-weight:700;">${s.nome}</span>
            <button class="btn btn-outline" style="width:auto;margin:0;padding:6px 12px;font-size:12.5px;color:var(--danger);" onclick="removerServico('${s.id}','${s.nome}')">Remover</button>
          </div>
          <select style="margin-top:6px;" onchange="atualizarServicoUnidade('${s.id}', this.value)">
            <option value="m²" ${s.unidade==='m²'?'selected':''}>m² — área (extensão × largura)</option>
            <option value="m" ${s.unidade==='m'?'selected':''}>m — comprimento linear (só extensão)</option>
            <option value="ha" ${s.unidade==='ha'?'selected':''}>ha — área em hectares (extensão × largura)</option>
            <option value="R$" ${s.unidade==='R$'?'selected':''}>R$ — valor fixo mensal</option>
          </select>
        </div>
      `).join('')}
      <div class="note" style="margin-top:8px;">O nome do serviço não pode ser alterado depois de cadastrado, para não desalinhar dos registros e metas já lançados. Para corrigir o nome, cadastre um novo serviço e remova este.</div>
    </div>
  `;

  container.innerHTML = `
    <div class="card">
      <label>Cidade</label>
      <select id="servico-cidade-select" onchange="selecionarCidadeServicos(this.value)">${opcoesCidade}</select>
      <div class="note" style="margin-top:6px;">Cada cidade tem seu próprio contrato — escolha a cidade pra ver e cadastrar o valor de cada serviço nela. Um serviço só aparece pra lançar registro nas cidades onde ele tiver um valor cadastrado.</div>
    </div>
    <div class="entry">
      <div class="entry-top">
        <div class="entry-title">Valores em ${cidadeSel.nome}</div>
      </div>
      ${blocoValoresPorCidade}
    </div>
    ${listaTodosServicos}
  `;
}

// ------------------------------ Usuários (admin) ----------------------------
function toggleUsCidade(){
  const isAdmin = document.getElementById('us-role').value === 'admin';
  document.getElementById('grp-us-cidade').style.display = isAdmin ? 'none' : '';
}

function popularSelectUsCidade(){
  const sel = document.getElementById('us-cidade');
  const atual = sel.value;
  sel.innerHTML = '<option value="">Selecione a cidade...</option>' + CIDADES.map(c=>`<option value="${c.id}">${c.nome}</option>`).join('');
  if(CIDADES.some(c=>c.id===atual)) sel.value = atual;
}

async function adicionarUsuario(){
  const nome = document.getElementById('us-nome').value.trim();
  const usuario = document.getElementById('us-usuario').value.trim();
  const senha = document.getElementById('us-senha').value;
  const role = document.getElementById('us-role').value;
  const cidadeId = document.getElementById('us-cidade').value;
  if(!nome || !usuario || senha.length < 4){
    toast('Preencha nome, usuário e uma senha com pelo menos 4 caracteres.');
    return;
  }
  try{
    await api('POST', '/api/users', { nome, usuario, senha, role, cidadeId });
    document.getElementById('us-nome').value = '';
    document.getElementById('us-usuario').value = '';
    document.getElementById('us-senha').value = '';
    document.getElementById('us-role').value = 'encarregado';
    document.getElementById('us-cidade').value = '';
    toggleUsCidade();
    await renderUsuarios();
    toast('Usuário criado ✓');
  }catch(e){
    toast(e.message || 'Não consegui criar o usuário.');
  }
}

function removerUsuario(id, nome){
  confirmarAcao('Remover o acesso de "'+nome+'"? A pessoa não vai mais conseguir entrar no app.', async ()=>{
    try{
      await api('DELETE', '/api/users/' + encodeURIComponent(id));
      await renderUsuarios();
    }catch(e){
      toast(e.message || 'Não consegui remover o usuário.');
    }
  });
}

async function atualizarUsuarioCidade(id, cidadeId){
  try{
    await api('PUT', '/api/users/' + encodeURIComponent(id), { cidadeId: cidadeId || null });
    toast('Cidade atualizada ✓');
  }catch(e){
    toast(e.message || 'Não consegui atualizar.');
  }
}

async function renderUsuarios(){
  if(!souAdmin()) return;
  await refreshCidades();
  popularSelectUsCidade();
  const usuarios = await api('GET', '/api/users');
  const container = document.getElementById('usuarios-lista');
  container.innerHTML = usuarios.map(u=>`
    <div class="entry">
      <div class="entry-top">
        <div>
          <div class="entry-title">${u.nome}</div>
          <div class="entry-sub">usuário: ${u.usuario}</div>
          <span class="badge">${u.role === 'admin' ? 'Administrador' : 'Encarregado'}</span>
        </div>
      </div>
      ${u.role === 'admin' ? '' : `
        <label style="margin-top:10px;">Cidade atribuída</label>
        <select onchange="atualizarUsuarioCidade('${u.id}', this.value)">
          <option value="">Nenhuma cidade atribuída</option>
          ${CIDADES.map(c=>`<option value="${c.id}" ${c.id===u.cidadeId?'selected':''}>${c.nome}</option>`).join('')}
        </select>
      `}
      <div class="entry-actions">
        <button class="del" onclick="removerUsuario('${u.id}', '${u.nome.replace(/'/g,"\\'")}')">Remover acesso</button>
      </div>
    </div>
  `).join('');
}

// ------------------------------ Exportar ------------------------------------
async function salvarConfig(){
  try{
    CONFIG = await api('PUT', '/api/config', {
      empresa: document.getElementById('cfg-empresa').value.trim(),
      cnpj: document.getElementById('cfg-cnpj').value.trim(),
      contrato: document.getElementById('cfg-contrato').value.trim()
    });
  }catch(e){
    toast('Não consegui salvar a identificação. ' + e.message);
  }
}

async function renderFiltrosExport(){
  await Promise.all([refreshEntries(), refreshConfig()]);
  popularFiltros();
  atualizarAvisoOtimizacao();
}

// ------------------------ Baixar fotos em ZIP ------------------------------
function baixarFotosZip(){
  if(!souAdmin()){ alert('Apenas o administrador pode baixar as fotos.'); return; }
  const { filtro } = filtroPeriodoExport();
  const cidade = document.getElementById('exp-cidade').value;
  const comFoto = ENTRIES.filter(e=>filtro(e) && (!cidade || e.cidade===cidade) && (e.fotoAntes || e.fotoDepois));
  if(comFoto.length===0){ alert('Nenhuma foto encontrada para esse filtro.'); return; }

  const params = new URLSearchParams();
  if(cidade) params.set('cidade', cidade);
  const inicio = document.getElementById('exp-data-inicio').value;
  const fim = document.getElementById('exp-data-fim').value;
  if(inicio || fim){
    if(inicio) params.set('inicio', inicio);
    if(fim) params.set('fim', fim);
  } else {
    const mes = document.getElementById('exp-mes').value;
    if(mes) params.set('mes', mes);
  }
  const a = document.createElement('a');
  a.href = '/api/exportar/fotos.zip?' + params.toString();
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast('Preparando o ZIP com ' + comFoto.length + ' registro(s) com foto — o download começa em instantes.');
}

// ----------------- Otimizar fotos antigas (criar miniaturas) ----------------
// Fotos cadastradas antes das miniaturas existirem só têm a versão grande
// (e as de antes da compressão podem ter vários MB). Aqui o próprio
// navegador do administrador baixa cada uma, gera a miniatura leve (e, se a
// foto for muito pesada, uma versão completa comprimida) e manda de volta
// pro servidor. Só precisa rodar uma vez — as fotos novas já nascem com
// miniatura.
function fotosPendentesDeOtimizar(){
  const pend = [];
  for(const e of ENTRIES){
    if(e.fotoAntes && !e.fotoAntesMini) pend.push({ e, campo:'fotoAntes' });
    if(e.fotoDepois && !e.fotoDepoisMini) pend.push({ e, campo:'fotoDepois' });
  }
  return pend;
}

let otimizandoFotos = false;
function atualizarAvisoOtimizacao(){
  const card = document.getElementById('card-otimizar-fotos');
  if(!card) return;
  if(!souAdmin()){ card.classList.add('hidden'); return; }
  const pend = fotosPendentesDeOtimizar();
  if(pend.length === 0 && !otimizandoFotos){ card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if(!otimizandoFotos){
    document.getElementById('otimizar-fotos-texto').innerHTML =
      'Existem <b>' + pend.length + ' foto(s) antiga(s)</b> sem a versão leve usada no relatório fotográfico — por isso ele demora pra carregar. ' +
      'Toque no botão abaixo uma única vez (de preferência no computador ou no Wi-Fi) e deixe esta tela aberta até terminar.';
  }
}

async function otimizarFotosAntigas(){
  if(otimizandoFotos) return;
  const pend = fotosPendentesDeOtimizar();
  if(pend.length === 0){ atualizarAvisoOtimizacao(); return; }
  otimizandoFotos = true;
  const btn = document.getElementById('btn-otimizar-fotos');
  const prog = document.getElementById('otimizar-fotos-progresso');
  btn.disabled = true;
  let ok = 0, falhas = 0;
  for(let i = 0; i < pend.length; i++){
    const { e, campo } = pend[i];
    prog.textContent = 'Otimizando foto ' + (i+1) + ' de ' + pend.length + '... não feche esta tela.';
    try{
      const resp = await fetch(e[campo], { credentials:'same-origin' });
      if(!resp.ok) throw new Error('foto não encontrada');
      const blob = await resp.blob();
      const bitmap = await carregarBitmap(blob);
      const corpo = {};
      corpo[campo + 'Mini'] = redimensionarBitmap(bitmap, MINI_LADO, MINI_QUALIDADE);
      // Foto grande demais (de antes da compressão): troca também a
      // versão completa por uma comprimida, igual as fotos novas.
      if(blob.size > 900 * 1024 || Math.max(bitmap.width, bitmap.height) > 1600){
        corpo[campo] = redimensionarBitmap(bitmap, 1600, 0.72);
      }
      const atualizado = await api('PUT', '/api/entries/' + encodeURIComponent(e.id) + '/otimizar-fotos', corpo);
      Object.assign(e, atualizado);
      ok++;
    }catch(err){
      falhas++;
    }
  }
  otimizandoFotos = false;
  btn.disabled = false;
  prog.textContent = 'Pronto! ' + ok + ' foto(s) otimizada(s)' + (falhas ? ' — ' + falhas + ' não puderam ser otimizadas (arquivo não encontrado ou corrompido).' : '.');
  await refreshEntries();
  atualizarAvisoOtimizacao();
  if(fotosPendentesDeOtimizar().length === 0) toast('Fotos otimizadas ✓ — o relatório fotográfico agora abre bem mais rápido.');
}

function csvEscape(v){
  v = String(v ?? '');
  if(v.includes(';') || v.includes('"') || v.includes('\n')){
    v = '"' + v.replace(/"/g,'""') + '"';
  }
  return v;
}

function exportarCSV(){
  const { filtro } = filtroPeriodoExport();
  const cidade = document.getElementById('exp-cidade').value;
  const entries = ENTRIES.filter(e=>filtro(e) && (!cidade || e.cidade===cidade))
    .sort((a,b)=>(a.cidade||'').localeCompare(b.cidade||'') || (a.data||'').localeCompare(b.data||''));
  if(entries.length===0){ alert('Nenhum registro para esse filtro.'); return; }

  const cols = ['Cidade','Rua','Extensão (m)','Largura (m)','Lados','Quantidade Medida','Unidade','Valor (R$)','Serviço','Data','Equipe','Observações'];
  const linhas = [cols.join(';')];
  entries.forEach(e=>{
    const isValorFixo = entryIsValorFixo(e);
    const area = areaTotal(e);
    linhas.push([
      csvEscape(e.cidade), csvEscape(enderecoCompleto(e)),
      isValorFixo?'':csvEscape(e.extensao), isValorFixo?'':csvEscape(e.largura), isValorFixo?'':csvEscape(e.lados),
      isValorFixo?'':(area===null?'':String(area).replace('.',',')),
      isValorFixo?'':csvEscape(e.unidade||'m²'),
      isValorFixo?String(parseFloat(e.valor)||0).replace('.',','):'',
      csvEscape(e.servico), e.data.split('-').reverse().join('/'), csvEscape(e.equipe), csvEscape(e.obs)
    ].join(';'));
  });
  const blob = new Blob(['﻿'+linhas.join('\n')], {type:'text/csv;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'medicao_' + periodoSlugExport() + slugCidadeArquivo(cidade) + '.csv';
  a.click();
  toast('Planilha exportada ✓');
}

// Nome de arquivo amigável quando um filtro de cidade está ativo (ex:
// "medicao_2026-08_sao-jose-do-rio-preto.csv").
function slugCidadeArquivo(cidade){
  if(!cidade) return '';
  return '_' + cidade.normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-zA-Z0-9]+/g,'-').replace(/^-+|-+$/g,'').toLowerCase();
}

// Número de contrato a mostrar no relatório: se uma cidade específica foi
// escolhida no filtro, usa o contrato cadastrado para ELA (aba Cidades);
// sem isso — ou em "Todas as cidades", que mistura várias — cai no campo
// geral "Contrato / Nº Processo" da aba Exportar.
function contratoParaRelatorio(cidadeFiltro){
  if(cidadeFiltro){
    if(souAdmin()){
      const c = CIDADES.find(c=>c.nome === cidadeFiltro);
      if(c && c.contrato) return c.contrato;
    } else if(CURRENT_USER.cidadeNome === cidadeFiltro && CURRENT_USER.cidadeContrato){
      return CURRENT_USER.cidadeContrato;
    }
  }
  return CONFIG.contrato || '';
}

function exportarMedicao(){
 try {
  // Relatório de Medição mostra valores de cobrança — acesso restrito ao
  // administrador (a aba Exportar já fica escondida pra quem não é admin;
  // essa checagem é só uma segunda trava).
  if(!souAdmin()){ alert('Apenas o administrador tem acesso a este relatório.'); return; }
  const { filtro, label } = filtroPeriodoExport();
  const cidadeFiltro = document.getElementById('exp-cidade').value;
  // Agrupado por serviço (pra manter o subtotal de cada serviço logo depois
  // do último lançamento dele) e, dentro de cada serviço, em ORDEM DE DATA
  // (do dia mais antigo pro mais recente). Se o relatório tiver mais de uma
  // cidade, separa por cidade antes da data.
  const entries = ENTRIES.filter(e=>filtro(e) && (!cidadeFiltro || e.cidade===cidadeFiltro))
    .sort((a,b)=>(a.servico||'').localeCompare(b.servico||'') || (a.cidade||'').localeCompare(b.cidade||'') || (a.data||'').localeCompare(b.data||'') || (a.rua||'').localeCompare(b.rua||'') || (a.criadoEm||'').localeCompare(b.criadoEm||''));
  if(entries.length===0){ alert('Nenhum registro para esse filtro.'); return; }

  const cfg = CONFIG;
  const cidades = [...new Set(entries.map(e=>e.cidade))].join(', ');
  const datasOrdenadas = entries.map(e=>e.data).sort();
  const periodo = datasOrdenadas.length ? datasOrdenadas[0].split('-').reverse().join('/') + ' a ' + datasOrdenadas[datasOrdenadas.length-1].split('-').reverse().join('/') : '';

  // Valor final de um lançamento: para serviço "R$" (custo fixo mensal) é o
  // valor digitado direto no registro; para os demais, é a quantidade medida
  // (área ou comprimento) vezes o valor por unidade cadastrado na aba
  // Serviços — assim o relatório já sai com quanto tem a receber por serviço.
  function valorCalculadoEntry(e){
    if(entryIsValorFixo(e)) return parseFloat(e.valor)||0;
    const area = areaTotal(e);
    return area === null ? 0 : area * valorUnitarioDoServico(e.servico, e.cidade);
  }

  const totalValor = entries.reduce((s,e)=>s+valorCalculadoEntry(e),0);
  // A linha TOTAL GERAL da tabela detalhada não soma mais a "quantidade
  // medida" (metragem) de todos os serviços juntos — somar metragens de
  // serviços diferentes (ex: m² de capina + m de meio-fio) não faz sentido,
  // e mesmo quando bate a mesma unidade o total de cada serviço já aparece
  // certinho no subtotal logo abaixo dele e na tabela "Resumo por Serviço".

  const win = window.open('', '_blank');
  if(!win){ alert('O navegador bloqueou a abertura da medição.\n\nToque em "Gerar Medição" novamente ou, se aparecer um aviso de pop-up bloqueado, toque nele e escolha "Permitir".'); return; }
  let html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Medição Mensal — ${label}</title>
  <style>
    @page { size: A4 landscape; margin: 14mm 12mm; }
    *{box-sizing:border-box;}
    body{font-family:Arial,Helvetica,sans-serif;color:#1E2430;margin:0;padding:20px;background:#fff;}
    .letterhead{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #00632B;padding-bottom:12px;margin-bottom:14px;}
    .letterhead .brand{display:flex;align-items:center;gap:12px;}
    .letterhead .brand img{width:48px;height:48px;object-fit:contain;}
    .letterhead h1{font-size:13px;color:#00632B;margin:0 0 3px;letter-spacing:.3px;}
    .letterhead .empresa{font-size:18px;color:#00632B;font-weight:700;letter-spacing:.2px;}
    .letterhead .cnpj{font-size:10px;color:#9AA4B2;}
    .letterhead .pagerinfo{font-size:11px;color:#6B7280;text-align:right;}
    .identificacao{display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:6px 20px;background:#F4F6F8;border:1px solid #E2E5EA;border-radius:8px;padding:10px 16px;margin-bottom:16px;font-size:11.5px;}
    .identificacao div{display:flex;justify-content:space-between;border-bottom:1px dotted #C7CDD6;padding:2px 0;}
    .identificacao b{color:#00632B;font-weight:700;}
    table{width:100%;border-collapse:collapse;margin-bottom:22px;}
    th{background:#00632B;color:#fff;font-size:10px;text-align:center;padding:6px 5px;border:1px solid #00632B;}
    td{font-size:10px;padding:5px;border:1px solid #E2E5EA;text-align:center;}
    td.left{text-align:left;}
    tfoot td{font-weight:700;background:#E6F0EA;border-top:2px solid #00632B;}
    h2.secao{font-size:13px;color:#00632B;margin:0 0 8px;}
    thead{display:table-header-group;}
    tr{page-break-inside:avoid;}
    .voltar-bar{position:sticky;top:0;background:#00632B;color:#fff;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;margin:-20px -20px 16px;font-size:12.5px;z-index:10;}
    .voltar-bar button{background:#fff;color:#00632B;border:none;border-radius:6px;padding:8px 14px;font-weight:700;font-size:13px;cursor:pointer;white-space:nowrap;}
    @media print { body{padding:0;} .voltar-bar{display:none;} }
  </style></head><body>

  <div class="voltar-bar">
    <span>Pronto! Use "Imprimir → Salvar como PDF" pra baixar.</span>
    <button onclick="window.close(); setTimeout(function(){ alert('Se a aba não fechou sozinha, troque de aba ou toque em voltar no navegador pra retornar ao app.'); }, 400);">← Voltar pro app</button>
  </div>

  <div class="letterhead">
    <div class="brand">
      <img src="/img/logo.jpg" alt="Logo">
      <div>
        <div class="empresa">${cfg.empresa || '[Nome da Construtora]'}</div>
        <h1>Medição Mensal de Serviços — Limpeza Urbana</h1>
        <div class="cnpj">${cfg.cnpj || ''}</div>
      </div>
    </div>
    <div class="pagerinfo">Documento de medição para faturamento</div>
  </div>

  <div class="identificacao">
    <div><b>Mês de Referência</b> <span>${label}</span></div>
    <div><b>Contrato / Nº Processo</b> <span>${contratoParaRelatorio(cidadeFiltro) || '(não informado)'}</span></div>
    <div><b>Cidade(s)</b> <span>${cidades}</span></div>
    <div><b>Período de Execução</b> <span>${periodo}</span></div>
  </div>

  <table>
    <thead><tr>
      <th>Nº</th><th>Cidade</th><th>Rua / Logradouro</th><th>Extensão (m)</th><th>Largura (m)</th><th>Lados</th>
      <th>Quantidade</th><th>Serviço Executado</th><th>Data</th><th>Equipe</th><th>Observações</th>
    </tr></thead>
    <tbody>`;

  // Linha de subtotal ao final de cada grupo de serviço (os registros já
  // vêm ordenados por serviço, então basta detectar quando o serviço muda).
  // Valores (unitário/total) não aparecem aqui — só quantidade; o valor de
  // cada serviço sai na tabela "Resumo por Serviço" no final do relatório.
  function linhaSubtotalServico(nomeServico, subArea, subUnidades){
    const qtdTxt = subUnidades.size === 1
      ? subArea.toLocaleString('pt-BR') + ' ' + [...subUnidades][0]
      : (subUnidades.size === 0 ? '' : '(unidades variadas)');
    return `<tr style="background:#E6F0EA;font-weight:700;">
      <td colspan="6" class="left">Total — ${nomeServico}</td>
      <td>${qtdTxt}</td>
      <td colspan="4"></td>
    </tr>`;
  }

  let grupoServico = null;
  let subArea = 0, subValor = 0;
  let subUnidades = new Set();
  let subPrecos = new Set(); // valores unitários distintos vistos no grupo (varia por cidade)
  let grupoIsValorFixo = false;
  const resumoServicos = []; // um item por serviço, pra montar o "Resumo por Serviço" no final
  entries.forEach((e,i)=>{
    const area = areaTotal(e);
    const isValorFixo = entryIsValorFixo(e);

    if(grupoServico !== null && e.servico !== grupoServico){
      html += linhaSubtotalServico(grupoServico, subArea, subUnidades);
      resumoServicos.push({ nome: grupoServico, area: subArea, valor: subValor, unidades: subUnidades, precos: subPrecos, isValorFixo: grupoIsValorFixo });
      subArea = 0; subValor = 0; subUnidades = new Set(); subPrecos = new Set();
    }
    grupoServico = e.servico;
    grupoIsValorFixo = isValorFixo;
    const valorEntry = valorCalculadoEntry(e);
    if(!isValorFixo && area !== null){
      subArea += area;
      subUnidades.add(e.unidade || 'm²');
      // Cada cidade pode ter um valor diferente pra esse serviço — se o
      // grupo tiver mais de um valor distinto, o resumo mostra um aviso em
      // vez de um número só (que estaria errado pra parte dos lançamentos).
      subPrecos.add(formatMoeda(valorUnitarioDoServico(e.servico, e.cidade)) + ' / ' + (e.unidade || 'm²'));
    }
    subValor += valorEntry;

    html += `<tr>
      <td>${i+1}</td>
      <td class="left">${e.cidade}</td>
      <td class="left">${enderecoCompleto(e)}</td>
      <td>${isValorFixo?'':(e.extensao||'')}</td>
      <td>${isValorFixo?'':(e.largura||'')}</td>
      <td>${isValorFixo?'':(e.lados||'')}</td>
      <td>${isValorFixo?'':(area===null?'':area.toLocaleString('pt-BR') + ' ' + (e.unidade||'m²'))}</td>
      <td class="left">${e.servico}</td>
      <td>${e.data.split('-').reverse().join('/')}</td>
      <td>${e.equipe||''}</td>
      <td class="left">${e.obs||''}</td>
    </tr>`;
  });
  if(grupoServico !== null){
    html += linhaSubtotalServico(grupoServico, subArea, subUnidades);
    resumoServicos.push({ nome: grupoServico, area: subArea, valor: subValor, unidades: subUnidades, precos: subPrecos, isValorFixo: grupoIsValorFixo });
  }

  html += `</tbody>
    <tfoot><tr>
      <td colspan="6" class="left">TOTAL GERAL</td>
      <td></td>
      <td colspan="4"></td>
    </tr></tfoot>
  </table>

  <h2 class="secao">Resumo por Serviço</h2>
  <table>
    <thead><tr>
      <th>Serviço</th><th>Quantidade Total</th><th>Valor Unitário (R$)</th><th>Valor Total (R$)</th>
    </tr></thead>
    <tbody>
      ${resumoServicos.map(r=>{
        // Cada serviço tem sua própria unidade de medida, e o valor por
        // unidade pode variar por cidade (contratos diferentes) — por isso
        // só mostramos um valor único quando todos os lançamentos do grupo
        // usaram o mesmo valor; se misturar cidades com valores diferentes,
        // avisamos em vez de mostrar um número que estaria errado pra parte
        // dos lançamentos (o Valor Total continua sempre certo, calculado
        // lançamento por lançamento).
        const qtdTxt = r.isValorFixo
          ? '—'
          : (r.unidades.size === 1 ? r.area.toLocaleString('pt-BR') + ' ' + [...r.unidades][0] : (r.unidades.size === 0 ? '' : '(unidades variadas)'));
        const unitTxt = r.isValorFixo
          ? 'Valor fixo mensal'
          : (r.precos.size === 1 ? [...r.precos][0] : (r.precos.size === 0 ? '—' : '(valores variados por cidade)'));
        return `<tr>
          <td class="left">${r.nome}</td>
          <td>${qtdTxt}</td>
          <td>${unitTxt}</td>
          <td>${formatMoeda(r.valor)}</td>
        </tr>`;
      }).join('')}
    </tbody>
    <tfoot><tr>
      <td colspan="3" class="left">TOTAL GERAL</td>
      <td>${formatMoeda(totalValor)}</td>
    </tr></tfoot>
  </table>

  <script>window.onload=()=>{setTimeout(()=>window.print(),400);}<\/script></body></html>`;
  win.document.write(html);
  win.document.close();
 } catch(err){
  alert('Não consegui gerar a medição. Erro: ' + (err && err.message ? err.message : err));
 }
}

function exportarFotos(){
 try {
  // Aba Exportar é restrita ao administrador; segunda trava aqui também.
  if(!souAdmin()){ alert('Apenas o administrador tem acesso a este relatório.'); return; }
  const { filtro, label } = filtroPeriodoExport();
  const cidadeFiltro = document.getElementById('exp-cidade').value;
  // Serviço "R$" (ajuda de custo mensal, tipo "Equipe Padrão") não tem foto
  // nem local — não faz sentido entrar no relatório fotográfico.
  const entries = ENTRIES.filter(e=>filtro(e) && (!cidadeFiltro || e.cidade===cidadeFiltro) && !entryIsValorFixo(e))
    // Em ORDEM DE DATA (do dia mais antigo pro mais recente); no mesmo dia,
    // pela rua. Se tiver mais de uma cidade, separa por cidade antes.
    .sort((a,b)=>(a.cidade||'').localeCompare(b.cidade||'') || (a.data||'').localeCompare(b.data||'') || (a.rua||'').localeCompare(b.rua||'') || (a.criadoEm||'').localeCompare(b.criadoEm||''));
  if(entries.length===0){ alert('Nenhum registro com foto para esse filtro.'); return; }

  const cfg = CONFIG;
  const cidades = [...new Set(entries.map(e=>e.cidade))].join(', ');
  const datasOrdenadas = entries.map(e=>e.data).sort();
  const periodo = datasOrdenadas.length ? datasOrdenadas[0].split('-').reverse().join('/') + ' a ' + datasOrdenadas[datasOrdenadas.length-1].split('-').reverse().join('/') : '';

  const win = window.open('', '_blank');
  if(!win){ alert('O navegador bloqueou a abertura do relatório.\n\nToque em "Gerar Relatório Fotográfico" novamente ou, se aparecer um aviso de pop-up bloqueado, toque nele e escolha "Permitir".'); return; }
  let html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório Fotográfico — ${label}</title>
  <style>
    @page { size: A4; margin: 18mm 16mm; }
    *{box-sizing:border-box;}
    body{font-family:Arial,Helvetica,sans-serif;color:#1E2430;margin:0;padding:24px;max-width:900px;margin:0 auto;background:#fff;}
    .letterhead{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #00632B;padding-bottom:14px;margin-bottom:18px;}
    .letterhead .brand{display:flex;align-items:center;gap:12px;}
    .letterhead .brand img{width:52px;height:52px;object-fit:contain;}
    .letterhead h1{font-size:14px;color:#00632B;margin:0 0 4px;letter-spacing:.3px;}
    .letterhead .empresa{font-size:19px;color:#00632B;font-weight:700;letter-spacing:.2px;}
    .letterhead .cnpj{font-size:10.5px;color:#9AA4B2;}
    .letterhead .pagerinfo{font-size:11px;color:#6B7280;text-align:right;}
    .identificacao{display:grid;grid-template-columns:1fr 1fr;gap:8px 24px;background:#F4F6F8;border:1px solid #E2E5EA;border-radius:8px;padding:14px 18px;margin-bottom:22px;font-size:12.5px;}
    .identificacao div{display:flex;justify-content:space-between;border-bottom:1px dotted #C7CDD6;padding:3px 0;}
    .identificacao b{color:#00632B;font-weight:700;}
    .item{page-break-inside:avoid;border:1px solid #E2E5EA;border-radius:10px;padding:16px 18px;margin-bottom:18px;}
    .item h2{margin:0 0 3px;font-size:15px;color:#1E2430;}
    .item .local{font-size:12px;color:#6B7280;margin-bottom:8px;}
    .item .meta{font-size:12px;color:#374151;background:#F9FAFB;border-radius:6px;padding:8px 10px;margin-bottom:12px;}
    .item .meta b{color:#00632B;}
    .imgs{display:flex;gap:12px;}
    .imgs figure{flex:1;margin:0;text-align:center;}
    /* Foto INTEIRA (sem cortar nem esticar), num quadro maior — foto em pé
       ou deitada aparece do jeito que foi tirada, com fundo cinza claro em
       volta quando ela não ocupa o quadro todo. */
    .imgs img{width:100%;height:300px;object-fit:contain;background:#F4F6F8;border-radius:8px;border:1px solid #E2E5EA;display:block;}
    .imgs .semfoto{width:100%;height:300px;border-radius:8px;border:1px dashed #C7CDD6;display:flex;align-items:center;justify-content:center;color:#9AA4B2;font-size:12px;}
    .imgs figure:first-child figcaption{color:#00632B;}
    .imgs figure:last-child figcaption{color:#ED6D22;}
    .imgs figcaption{font-size:11px;font-weight:700;letter-spacing:.5px;margin-top:5px;}
    .obs{font-size:11.5px;color:#6B7280;margin-top:10px;font-style:italic;}
    .assinaturas{display:flex;gap:40px;margin-top:40px;page-break-inside:avoid;}
    .bloco-final{page-break-inside:avoid;break-inside:avoid;}
    .assinatura{flex:1;text-align:center;}
    .linha{border-top:1px solid #1E2430;margin-bottom:6px;padding-top:6px;}
    .assinatura .cargo{font-size:11px;color:#6B7280;}
    .voltar-bar{position:sticky;top:0;background:#00632B;color:#fff;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;margin:-20px -20px 16px;font-size:12.5px;z-index:10;}
    .voltar-bar button{background:#fff;color:#00632B;border:none;border-radius:6px;padding:8px 14px;font-weight:700;font-size:13px;cursor:pointer;white-space:nowrap;}
    @media print { body{padding:0;} .item{page-break-inside:avoid;} .voltar-bar{display:none;} }
  </style></head><body>

  <div class="voltar-bar">
    <span id="status-fotos">Carregando fotos, aguarde...</span>
    <button onclick="window.close(); setTimeout(function(){ alert('Se a aba não fechou sozinha, troque de aba ou toque em voltar no navegador pra retornar ao app.'); }, 400);">← Voltar pro app</button>
  </div>

  <div class="letterhead">
    <div class="brand">
      <img src="/img/logo.jpg" alt="Logo">
      <div>
        <div class="empresa">${cfg.empresa || '[Nome da Construtora]'}</div>
        <h1>Relatório Fotográfico Mensal — Limpeza Urbana</h1>
        <div class="cnpj">${cfg.cnpj || ''}</div>
      </div>
    </div>
    <div class="pagerinfo">Documento anexo à Medição Mensal</div>
  </div>

  <div class="identificacao">
    <div><b>Mês de Referência</b> <span>${label}</span></div>
    <div><b>Contrato / Nº Processo</b> <span>${contratoParaRelatorio(cidadeFiltro) || '(não informado)'}</span></div>
    <div><b>Cidade(s)</b> <span>${cidades}</span></div>
    <div><b>Período de Execução</b> <span>${periodo}</span></div>
  </div>
  `;

  // Cada registro vira um bloco. O ÚLTIMO bloco fica junto com as
  // assinaturas (ver .bloco-final): se não couberem os dois no fim da
  // página, o último registro desce junto pra página seguinte — assim a
  // assinatura nunca fica sozinha numa folha.
  const blocos = entries.map(e=>`<div class="item">
      <h2>${enderecoCompleto(e)}</h2>
      <div class="local">${e.cidade}</div>
      <div class="meta">
        <b>Serviço:</b> ${e.servico} &nbsp;·&nbsp; <b>Data:</b> ${e.data.split('-').reverse().join('/')} &nbsp;·&nbsp; <b>Equipe:</b> ${e.equipe||'-'}<br>
        <b>Medição:</b> ${formatMedida(e) || '-'}
      </div>
      <div class="imgs">
        <figure>
          ${e.fotoAntes?`<img src="${fotoParaExibir(e,'fotoAntes')}">`:'<div class="semfoto">Sem foto</div>'}
          <figcaption>ANTES</figcaption>
        </figure>
        <figure>
          ${e.fotoDepois?`<img src="${fotoParaExibir(e,'fotoDepois')}">`:'<div class="semfoto">Sem foto</div>'}
          <figcaption>DEPOIS</figcaption>
        </figure>
      </div>
      ${e.obs?`<div class="obs">Observações: ${e.obs}</div>`:''}
    </div>`);
  html += blocos.slice(0, -1).join('');

  html += `
  <div class="bloco-final">
  ${blocos[blocos.length - 1]}
  <div class="assinaturas">
    <div class="assinatura">
      <div class="linha">&nbsp;</div>
      <div class="cargo">Responsável Técnico — ${cfg.empresa || '[Nome da Construtora]'}</div>
    </div>
    <div class="assinatura">
      <div class="linha">&nbsp;</div>
      <div class="cargo">Fiscalização — Prefeitura Municipal</div>
    </div>
  </div>
  </div>
  <script>
  (function(){
    // Antes, o relatório mandava imprimir 400ms depois de abrir, sem checar
    // se as fotos já tinham carregado — em fotos grandes (principalmente as
    // antigas, de antes da compressão) ou em internet de celular mais lenta,
    // isso fazia o PDF sair com foto faltando, ou parecer "travado" enquanto
    // as fotos ainda estavam baixando escondido atrás da tela de impressão.
    // Agora espera de verdade as fotos carregarem (ou desistirem de tentar),
    // mostrando o progresso, antes de mandar imprimir.
    var jaChamou = false;
    function chamarImpressao(){
      if(jaChamou) return;
      jaChamou = true;
      var status = document.getElementById('status-fotos');
      if(status) status.textContent = 'Pronto! Use "Imprimir → Salvar como PDF" pra baixar.';
      setTimeout(function(){ window.print(); }, 200);
    }
    function esperarFotos(){
      var imgs = document.querySelectorAll('.imgs img');
      var total = imgs.length;
      var status = document.getElementById('status-fotos');
      if(total === 0){ chamarImpressao(); return; }
      var prontos = 0;
      function atualizaStatus(){
        if(status) status.textContent = 'Carregando fotos... ' + prontos + '/' + total;
      }
      atualizaStatus();
      function marcarPronto(){
        prontos++;
        atualizaStatus();
        if(prontos >= total) chamarImpressao();
      }
      imgs.forEach(function(img){
        if(img.complete) marcarPronto();
        else {
          img.addEventListener('load', marcarPronto);
          img.addEventListener('error', marcarPronto);
        }
      });
      // Se alguma foto travar pra sempre (internet ruim demais), não deixa
      // esperando eternamente — depois de 25s imprime do jeito que estiver.
      setTimeout(chamarImpressao, 25000);
    }
    // Chama direto, sem esperar o evento "load" da janela: esse script já
    // roda depois que todas as tags <img> foram inseridas na página (está
    // no fim do HTML), então o navegador já começou a baixar as fotos — só
    // falta esperar cada uma terminar. (O evento "load" de uma janela criada
    // via document.write não é confiável pra isso: em alguns navegadores ele
    // dispara antes mesmo das fotos terminarem de carregar.)
    esperarFotos();
  })();
  <\/script></body></html>`;
  win.document.write(html);
  win.document.close();
 } catch(err){
  alert('Não consegui gerar o relatório fotográfico. Erro: ' + (err && err.message ? err.message : err));
 }
}
