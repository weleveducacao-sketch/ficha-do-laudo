/* No programa local, faz o papel do claude.ai para a ficha: banco (db), anexos (assets),
   salvar arquivo (downloads) e Claude (sample), tudo pela ponte appAPI do Electron. */
(function () {
  var A = window.appAPI;
  if (!A) return;

  /* ---------- banco ---------- */
  var cache = null, subs = [];
  var pronto = A.dbAll().then(function (o) { cache = o || {}; });
  function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
  function snap(col, campo, dir) {
    var docs = Object.keys(cache).filter(function (k) { return k.indexOf(col + "/") === 0 && k.split("/").length === 2; })
      .map(function (k) { return { id: k.slice(col.length + 1), d: cache[k] }; });
    if (campo) docs.sort(function (a, b) { var x = (a.d || {})[campo] || "", y = (b.d || {})[campo] || ""; return (x < y ? -1 : x > y ? 1 : 0) * (dir === "desc" ? -1 : 1); });
    return { docs: docs.map(function (x) { return { id: x.id, exists: true, data: function () { return clone(x.d); } }; }) };
  }
  function avisar() { subs.forEach(function (s) { try { s.cb(snap(s.col, s.campo, s.dir)); } catch (e) {} }); }
  var db = {
    doc: function (p) {
      return {
        get: function () { return pronto.then(function () { return { exists: p in cache, data: function () { return clone(cache[p]); } }; }); },
        set: function (body) { return A.dbSet(p, clone(body)).then(function () { cache[p] = clone(body); setTimeout(avisar, 0); }); },
      };
    },
    collection: function (col) {
      var q = { campo: null, dir: "asc" };
      return {
        orderBy: function (c, d) { q.campo = c; q.dir = d || "asc"; return this; },
        onSnapshot: function (cb, err) {
          var s = { col: col, campo: q.campo, dir: q.dir, cb: cb };
          subs.push(s);
          pronto.then(function () { cb(snap(col, q.campo, q.dir)); }, function (e) { if (err) err(e); });
          return function () { subs = subs.filter(function (x) { return x !== s; }); };
        },
      };
    },
  };

  /* ---------- anexos ---------- */
  var assets = {
    upload: function (blob, opts) { return blob.arrayBuffer().then(function (buf) { return A.assetPut(buf, blob.type || (opts && opts.type) || "application/octet-stream"); }); },
    delete: function (id) { return A.assetDel(id); },
    list: function () { return Promise.resolve({ assets: [], usage: {} }); },
  };

  /* ---------- salvar arquivo ---------- */
  var downloads = {
    save: function (o) {
      var d = o.data instanceof Blob ? o.data : new Blob([o.data]);
      return d.arrayBuffer().then(function (buf) { return A.download(o.filename || "arquivo", buf); })
        .then(function (r) { if (!r || !r.ok) throw { code: "declined", message: "cancelado" }; });
    },
  };

  /* ---------- Claude pela API ---------- */
  function b64(buf) { var u = new Uint8Array(buf), s = ""; for (var i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); }
  function prepararImagem(blob) {
    /* a API aceita jpeg/png/gif/webp; imagens grandes são reduzidas para no máximo 1568 px */
    return createImageBitmap(blob).then(function (bm) {
      var m = Math.min(1, 1568 / Math.max(bm.width, bm.height)), c = document.createElement("canvas");
      c.width = Math.round(bm.width * m); c.height = Math.round(bm.height * m);
      c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height);
      return new Promise(function (res) { c.toBlob(res, "image/jpeg", 0.88); });
    }).then(function (b) { return b.arrayBuffer().then(function (buf) { return { tipo: "image/jpeg", b64: b64(buf) }; }); });
  }
  function rodar(input, opts, json) {
    opts = opts || {};
    var id = Date.now().toString(36) + Math.random().toString(36).slice(2);
    if (opts.signal) {
      if (opts.signal.aborted) return Promise.reject({ code: "cancelled", message: "interrompido" });
      opts.signal.addEventListener("abort", function () { A.aiCancel(id); });
    }
    return Promise.all((opts.images || []).map(prepararImagem)).then(function (imgs) {
      return A.aiRun({ id: id, input: input, tier: opts.modelTier || "default", json: !!json, imagens: imgs });
    }).then(function (r) {
      if (r.erro === "sem_chave") { abrirConfig("Para a IA ler documentos e escrever, cole a chave da API do serviço escolhido."); throw { code: "not_granted", message: "falta a chave da API (botão Configurações, no canto da tela)" }; }
      if (r.erro === "chave_invalida") { abrirConfig("A chave da API não foi aceita. Confira e cole de novo."); throw { code: "not_granted", message: "chave da API inválida" }; }
      if (r.erro === "codex_ausente") { abrirConfig("O Codex não foi encontrado neste computador. Instale o aplicativo Codex da OpenAI ou indique onde está o codex.exe."); throw { code: "not_granted", message: "Codex não encontrado (botão Configurações)" }; }
      if (r.erro === "codex_login") { abrirConfig("O Codex não está conectado à sua conta do ChatGPT. Clique em Entrar com o ChatGPT."); throw { code: "not_granted", message: "Codex sem login no ChatGPT (botão Configurações)" }; }
      if (r.erro === "sem_internet") throw { code: "sem_internet", message: "sem conexão com a internet" };
      if (r.erro) throw { code: r.erro, message: r.mensagem || r.erro };
      mostrarUso(r.usoTotal, r.custo);
      return { text: r.texto, truncated: !!r.truncado };
    });
  }
  function lerJSON(t) {
    t = String(t || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try { return JSON.parse(t); } catch (e) {}
    var i = t.search(/[\[{]/), j = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
    if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch (e) {} }
    throw { code: "invalid_json", message: "resposta fora do formato", text: t };
  }
  var sample = function (input, opts) { return rodar(input, opts, false); };
  sample.json = function (input, opts) { return rodar(input, opts, true).then(function (r) { return lerJSON(r.text); }); };
  sample.limits = function () { return Promise.resolve({ images: { maxCount: 20 } }); };

  var NS = { db: db, assets: assets, downloads: downloads, sample: sample, user: { isOwner: function () { return true; }, canEdit: function () { return true; }, can: function () { return true; } } };
  window.claude = { use: function (n) { return Promise.resolve(NS[n] || null); } };

  /* ---------- botão de configurações (chave da API, pasta de dados, gasto) ---------- */
  var css = document.createElement("style");
  css.textContent = "#appcfg{position:fixed;right:14px;bottom:14px;z-index:50;font:13px system-ui,'Segoe UI',sans-serif}" +
    "#appcfg>button{background:var(--card,#fff);border:1px solid var(--line,#ccc);border-radius:999px;padding:7px 14px;box-shadow:0 2px 8px rgba(0,0,0,.12);cursor:pointer;color:var(--ink,#1c2733)}" +
    "#appcfgp{position:fixed;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;z-index:60;padding:16px}" +
    "#appcfgp .box{background:var(--card,#fff);color:var(--ink,#1c2733);border:1px solid var(--line,#ccc);border-radius:8px;max-width:520px;width:100%;padding:20px;display:grid;gap:10px;font:14px system-ui,'Segoe UI',sans-serif}" +
    "#appcfgp h2{margin:0;font-size:18px}#appcfgp .m{font-size:12px;color:var(--muted,#5d6b78)}#appcfgp .row{display:flex;gap:8px;flex-wrap:wrap}#appcfgp input{flex:1 1 220px;padding:7px 9px;border:1px solid var(--line,#ccc);border-radius:4px;background:var(--field,#fff);color:inherit}" +
    "#appcfgp button{padding:6px 12px;border:1px solid var(--line,#ccc);border-radius:4px;background:var(--card,#fff);color:inherit;cursor:pointer}#appcfgp button.pri{background:var(--accent,#17605a);color:var(--accent-ink,#fff);border-color:var(--accent,#17605a);font-weight:600}" +
    "#appcfgp .aviso{color:var(--warn,#a4570b);font-weight:600}" +
    "#appcfgp .box{max-height:calc(100vh - 32px);overflow:auto}#appcfgp .ops{display:grid;gap:6px}" +
    "#appcfgp .op{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--line,#ccc);border-radius:4px;padding:8px 10px;cursor:pointer;background:var(--field,#fff)}" +
    "#appcfgp .op:has(input:checked){border-color:var(--accent,#17605a)}#appcfgp .op input{margin-top:3px;flex:none}#appcfgp .op span{display:grid;gap:2px}" +
    "#appcfgp .pn{display:grid;gap:8px;border-left:2px solid var(--line-hi,#999);padding-left:10px}#appcfgp [hidden]{display:none!important}";
  document.head.appendChild(css);
  function real(v) { return "US$ " + (v || 0).toFixed(2).replace(".", ","); }
  var ultimoUso = null;
  function mostrarUso(total) { ultimoUso = total; }
  var NOMES = { claude: "Claude (Anthropic)", openai: "OpenAI (chave da API)", codex: "ChatGPT pelo Codex" };
  function abrirConfig(aviso) {
    A.cfgInfo().then(function (info) {
      var velho = document.getElementById("appcfgp"); if (velho) velho.remove();
      var p = document.createElement("div"); p.id = "appcfgp";
      var pv = info.provedor;
      function opc(v, t, m) { return '<label class="op"><input type="radio" name="appprov" value="' + v + '"' + (pv === v ? " checked" : "") + '><span><b>' + t + '</b><span class="m">' + m + "</span></span></label>"; }
      p.innerHTML = '<div class="box" role="dialog" aria-modal="true" aria-labelledby="appcfgt"><h2 id="appcfgt">Configurações do programa</h2>' +
        (aviso ? '<div class="aviso"></div>' : "") +
        '<div><b>Inteligência artificial que lê os documentos e escreve o laudo</b></div>' +
        '<div class="ops">' +
        opc("claude", "Claude (Anthropic)", "Chave da API da Anthropic, cobrada por uso em console.anthropic.com.") +
        opc("openai", "OpenAI", "Chave da API da OpenAI, cobrada por uso em platform.openai.com (não é a assinatura do ChatGPT).") +
        opc("codex", "ChatGPT pelo Codex", "Usa a sua assinatura do ChatGPT (Plus, Pro...) pelo aplicativo Codex instalado neste computador. Sem chave; o uso conta no limite da assinatura.") +
        "</div>" +
        '<div class="pn" data-p="claude"><div class="m">A chave fica guardada protegida neste computador.</div>' +
        '<div class="row"><input type="password" id="appk" autocomplete="off" placeholder="' + (info.temChave ? "Chave já cadastrada - cole outra para trocar" : "Chave da Anthropic (sk-ant-...)") + '"><button class="pri" id="appks">Salvar chave</button>' + (info.temChave ? '<button id="appkx">Apagar</button>' : "") + "</div></div>" +
        '<div class="pn" data-p="openai"><div class="m">A chave fica guardada protegida neste computador.</div>' +
        '<div class="row"><input type="password" id="appko" autocomplete="off" placeholder="' + (info.temChaveOpenai ? "Chave já cadastrada - cole outra para trocar" : "Chave da OpenAI (sk-...)") + '"><button class="pri" id="appkos">Salvar chave</button>' + (info.temChaveOpenai ? '<button id="appkox">Apagar</button>' : "") + "</div>" +
        '<div class="m">Modelo (troque se a OpenAI lançar outro):</div><div class="row"><input type="text" id="appmo" autocomplete="off"><button id="appmos">Salvar modelo</button></div></div>' +
        '<div class="pn" data-p="codex"><div class="m" id="appcx">Verificando o Codex...</div>' +
        '<div class="row"><button class="pri" id="appcxl">Entrar com o ChatGPT</button><button id="appcxe">Indicar o codex.exe</button><button id="appcxv">Verificar de novo</button></div>' +
        '<div class="m">Se o Codex não estiver instalado: baixe o aplicativo Codex no site da OpenAI ou na Microsoft Store, abra uma vez e entre com a sua conta do ChatGPT.</div></div>' +
        '<div><b>Pasta dos dados</b><div class="m" id="appp"></div></div><div class="row"><button id="appab">Abrir a pasta</button><button id="appmu">Mudar a pasta</button></div>' +
        '<div><b>Uso da IA (estimado)</b><div class="m" id="appu"></div></div>' +
        '<div class="row" style="justify-content:flex-end"><button id="appf">Fechar</button></div></div>';
      document.body.appendChild(p);
      if (aviso) p.querySelector(".aviso").textContent = aviso;
      p.querySelector("#appp").textContent = info.pasta;
      p.querySelector("#appmo").value = info.modeloOpenai || "";
      p.querySelector("#appmo").placeholder = info.modeloOpenaiPadrao || "";
      var u = info.uso || {};
      p.querySelector("#appu").textContent = (u.custo ? real(u.custo) + " com o Claude · " : "") + Math.round((u.entrada || 0) / 1000) + " mil tokens lidos e " + Math.round((u.saida || 0) / 1000) + " mil escritos no total.";
      function mostrar() {
        Array.prototype.forEach.call(p.querySelectorAll(".pn"), function (x) { x.hidden = x.getAttribute("data-p") !== pv; });
        if (pv === "codex") verCodex();
      }
      function verCodex() {
        var m = p.querySelector("#appcx"); m.textContent = "Verificando o Codex...";
        A.cfgCodexStatus().then(function (s) {
          if (!s.caminho) { m.textContent = "Codex não encontrado neste computador."; return; }
          m.textContent = (s.logado ? "Pronto: o Codex está conectado à sua conta do ChatGPT." : "Codex encontrado, mas sem login no ChatGPT. Clique em Entrar com o ChatGPT.") ;
          m.title = s.caminho;
        });
      }
      Array.prototype.forEach.call(p.querySelectorAll('input[name="appprov"]'), function (r) {
        r.onchange = function () { pv = r.value; A.cfgProvedor(pv).then(function () { mostrar(); var b = document.querySelector("#appcfg>button"); if (b) b.textContent = "Configurações · " + NOMES[pv]; }); };
      });
      function fechar() { p.remove(); }
      p.addEventListener("click", function (e) { if (e.target === p) fechar(); });
      p.querySelector("#appf").onclick = fechar;
      p.querySelector("#appks").onclick = function () { var k = p.querySelector("#appk").value.trim(); if (!k) return; A.cfgChave(k, "claude").then(function () { abrirConfig(); }); };
      var x = p.querySelector("#appkx"); if (x) x.onclick = function () { A.cfgChave("", "claude").then(function () { abrirConfig(); }); };
      p.querySelector("#appkos").onclick = function () { var k = p.querySelector("#appko").value.trim(); if (!k) return; A.cfgChave(k, "openai").then(function () { abrirConfig(); }); };
      var xo = p.querySelector("#appkox"); if (xo) xo.onclick = function () { A.cfgChave("", "openai").then(function () { abrirConfig(); }); };
      p.querySelector("#appmos").onclick = function () { A.cfgModeloOpenai(p.querySelector("#appmo").value).then(function (m) { p.querySelector("#appmo").value = m; }); };
      p.querySelector("#appcxv").onclick = verCodex;
      p.querySelector("#appcxe").onclick = function () { A.cfgCodexEscolher().then(function (s) { if (s) verCodex(); }); };
      p.querySelector("#appcxl").onclick = function () {
        var b = this; b.disabled = true; p.querySelector("#appcx").textContent = "Abrindo o navegador para você entrar na conta do ChatGPT... Depois de entrar, volte aqui.";
        A.cfgCodexLogin().then(function (r) { b.disabled = false; p.querySelector("#appcx").textContent = r.ok ? "Pronto: o Codex está conectado à sua conta do ChatGPT." : "Não conectou: " + (r.texto || "tente de novo."); });
      };
      p.querySelector("#appab").onclick = function () { A.cfgAbrirPasta(); };
      p.querySelector("#appmu").onclick = function () { A.cfgPasta().then(function (np) { if (np) location.reload(); }); };
      mostrar();
    });
  }
  function botao() {
    if (document.getElementById("appcfg")) return;
    var d = document.createElement("div"); d.id = "appcfg";
    var b = document.createElement("button"); b.type = "button"; b.textContent = "Configurações"; b.onclick = function () { abrirConfig(); };
    d.appendChild(b); document.body.appendChild(d);
    A.cfgInfo().then(function (i) {
      b.textContent = "Configurações · " + NOMES[i.provedor];
      var pronto = i.provedor === "codex" ? !!i.codexCaminho : i.provedor === "openai" ? i.temChaveOpenai : i.temChave;
      if (!pronto) abrirConfig("Bem-vindo! Escolha a inteligência artificial que vai ler os documentos e escrever o laudo. O resto da ficha funciona sem ela.");
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", botao); else botao();
})();
