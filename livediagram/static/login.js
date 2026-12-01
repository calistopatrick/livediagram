// Tela de login do Live Diagram.
// Primeiro acesso (nenhuma conta): mostra "Criar a primeira conta" (vira administrador).
// Depois disso: só login; novas contas são criadas por um administrador dentro do app.
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $('form'), errorBox = $('error'), submit = $('submit');
  let mode = 'login';        // 'login' | 'signup'
  let hasUsers = true;

  function setMode(next) {
    mode = next;
    const signup = mode === 'signup';
    $('title').textContent = signup ? 'Criar a primeira conta' : 'Entrar no Live Diagram';
    $('subtitle').textContent = signup
      ? 'Esta conta será o administrador. Depois você cria as contas da equipe dentro do app.'
      : 'Use o e-mail e a senha da sua conta.';
    $('field-name').hidden = !signup;
    $('field-confirm').hidden = !signup;
    $('remember-row').hidden = signup;
    $('help').hidden = signup;
    $('password').autocomplete = signup ? 'new-password' : 'current-password';
    submit.textContent = signup ? 'Criar conta e entrar' : 'Continuar';
    $('switch-top').textContent = signup ? 'Entrar' : 'Criar conta';
    $('switch-bottom').querySelector('span').textContent = signup
      ? 'Já tenho conta: entrar' : 'Criar a primeira conta (administrador)';
    // "Criar conta" só aparece enquanto não existir nenhuma conta
    $('switch-top').hidden = hasUsers;
    $('switch-bottom').hidden = hasUsers;
    showError('');
    (signup ? $('name') : $('email')).focus();
  }

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.hidden = !msg;
  }

  async function post(url, body) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error('Sem resposta do servidor. Verifique se o "python app.py" está rodando.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
    return data;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('email').value.trim(), password = $('password').value;
    if (mode === 'signup') {
      if (!$('name').value.trim()) return showError('Informe o seu nome.');
      if (password.length < 6) return showError('A senha precisa ter pelo menos 6 caracteres.');
      if (password !== $('confirm').value) return showError('As senhas não conferem.');
    } else if (!email || !password) {
      return showError('Informe e-mail e senha.');
    }
    submit.disabled = true;
    showError('');
    try {
      if (mode === 'signup') await post('/api/auth/signup', { name: $('name').value.trim(), email, password });
      else await post('/api/auth/login', { email, password, remember: $('remember').checked });
      location.replace('/');
    } catch (err) {
      showError(err.message);
      submit.disabled = false;
      $('password').select();
    }
  });

  $('toggle-pass').addEventListener('click', () => {
    const show = $('password').type === 'password';
    $('password').type = show ? 'text' : 'password';
    $('confirm').type = $('password').type;
    $('toggle-pass').setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
  });
  $('switch-top').addEventListener('click', () => setMode(mode === 'login' ? 'signup' : 'login'));
  $('switch-bottom').addEventListener('click', () => setMode(mode === 'login' ? 'signup' : 'login'));

  fetch('/api/auth/state').then((r) => r.json()).then((st) => {
    if (st.user) { location.replace('/'); return; }
    hasUsers = st.hasUsers;
    setMode(hasUsers ? 'login' : 'signup');
  }).catch(() => setMode('login'));
})();
