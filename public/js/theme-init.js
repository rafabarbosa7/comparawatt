// Aplica o tema guardado antes da primeira pintura (evita "flash" de tema errado).
try {
  var t = localStorage.getItem("theme");
  if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
} catch (e) { /* armazenamento indisponível */ }
