// URL do App da Web do Google Apps Script (termina em /exec).
// Depois de trocar, aumente VERSAO em sw.js para os celulares baixarem o arquivo novo.
window.CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbwjnLe72ytgKDwuzFJaJZ2_EmaENPd5HK30Kef9mrKGguxf4t96SF8cmQTaGQoPrdKlpw/exec'
};

// Rodando no computador com tools/servidor-teste.js, usa a API simulada local.
if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
  window.CONFIG.API_URL = '/api';
}
