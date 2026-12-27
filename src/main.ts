import './style.css';
import { Game } from './core/Game';
import { galpao } from './level/galpao';
import { testRange } from './level/testRange';

// ?mapa=teste abre o campo de testes da Fase 0
const params = new URLSearchParams(location.search);
const level = params.get('mapa') === 'teste' ? testRange : galpao;
// ?bots=0: sem bots (testes manuais e automatizados das regras)
const simOptions = params.get('bots') === '0' ? { bots: false } : {};

const canvas = document.getElementById('game') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLDivElement;

const game = new Game(canvas, ui);
// ?debug=1: expõe o jogo no console (testes e capturas automatizadas)
if (params.get('debug') === '1') (window as unknown as { __game: Game }).__game = game;
game.init(level, simOptions).catch((err: unknown) => {
  console.error(err);
  ui.innerHTML = `<div class="overlay fatal"><p>Não foi possível iniciar o jogo.</p><pre>${String(
    err instanceof Error ? err.message : err,
  )}</pre></div>`;
});
