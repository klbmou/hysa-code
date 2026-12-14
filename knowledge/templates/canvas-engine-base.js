/**
 * GOLDEN CANVAS GAME ENGINE — Vanilla JS, zero dependencies.
 * Merge of resources.js + sprite.js + input.js from HTML5 Canvas boilerplate.
 * Provides: resource loader, sprite renderer, keyboard input, game loop,
 * collision helpers, and entity management.
 *
 * BUILD ON TOP OF THIS ENGINE — do not replace it.
 */

// ── Cross-browser requestAnimationFrame ─────────────────────────────────────
var requestAnimFrame = (function () {
  return (
    window.requestAnimationFrame ||
    window.webkitRequestAnimationFrame ||
    window.mozRequestAnimationFrame ||
    window.oRequestAnimationFrame ||
    window.msRequestAnimationFrame ||
    function (callback) {
      window.setTimeout(callback, 1000 / 60);
    }
  );
})();

// ── Resource Loader ─────────────────────────────────────────────────────────
var resources = (function () {
  var resourceCache = {};
  var readyCallbacks = [];

  function _load(url) {
    if (resourceCache[url]) return;
    var img = new Image();
    img.onload = function () {
      resourceCache[url] = img;
      if (isReady()) {
        readyCallbacks.forEach(function (fn) { fn(); });
      }
    };
    resourceCache[url] = false;
    img.src = url;
  }

  function load(urlOrArr) {
    if (urlOrArr instanceof Array) {
      urlOrArr.forEach(function (url) { _load(url); });
    } else {
      _load(urlOrArr);
    }
  }

  function get(url) { return resourceCache[url]; }

  function isReady() {
    for (var k in resourceCache) {
      if (resourceCache.hasOwnProperty(k) && !resourceCache[k]) return false;
    }
    return true;
  }

  function onReady(func) { readyCallbacks.push(func); }

  return { load: load, get: get, onReady: onReady, isReady: isReady };
})();

// ── Sprite Renderer ─────────────────────────────────────────────────────────
function Sprite(url, pos, size, speed, frames, dir, once) {
  this.pos = pos;
  this.size = size;
  this.speed = typeof speed === 'number' ? speed : 0;
  this.frames = frames;
  this._index = 0;
  this.url = url;
  this.dir = dir || 'horizontal';
  this.once = once;
  this.done = false;
}

Sprite.prototype = {
  update: function (dt) {
    this._index += this.speed * dt;
  },

  render: function (ctx) {
    var frame;
    if (this.speed > 0) {
      var max = this.frames.length;
      var idx = Math.floor(this._index);
      frame = this.frames[idx % max];
      if (this.once && idx >= max) {
        this.done = true;
        return;
      }
    } else {
      frame = 0;
    }
    var x = this.pos[0];
    var y = this.pos[1];
    if (this.dir === 'vertical') {
      y += frame * this.size[1];
    } else {
      x += frame * this.size[0];
    }
    ctx.drawImage(
      resources.get(this.url),
      x, y,
      this.size[0], this.size[1],
      0, 0,
      this.size[0], this.size[1],
    );
  },
};

// ── Keyboard Input ──────────────────────────────────────────────────────────
var input = (function () {
  var pressedKeys = {};

  function setKey(event, status) {
    var code = event.keyCode;
    var key;
    switch (code) {
      case 32: key = 'SPACE'; break;
      case 37: key = 'LEFT'; break;
      case 38: key = 'UP'; break;
      case 39: key = 'RIGHT'; break;
      case 40: key = 'DOWN'; break;
      default: key = String.fromCharCode(code);
    }
    pressedKeys[key] = status;
  }

  document.addEventListener('keydown', function (e) { setKey(e, true); });
  document.addEventListener('keyup', function (e) { setKey(e, false); });
  window.addEventListener('blur', function () { pressedKeys = {}; });

  return {
    isDown: function (key) { return pressedKeys[key.toUpperCase()]; },
  };
})();

// ── Canvas Setup ────────────────────────────────────────────────────────────
var canvas = document.createElement('canvas');
var ctx = canvas.getContext('2d');
canvas.width = 512;
canvas.height = 480;
document.body.appendChild(canvas);

// ── Game State ──────────────────────────────────────────────────────────────
var player = { pos: [0, 0] };
var bullets = [];
var enemies = [];
var explosions = [];
var lastTime;
var gameTime = 0;
var isGameOver = false;
var score = 0;
var scoreEl = null;

// Speed in pixels per second
var playerSpeed = 200;
var bulletSpeed = 500;
var enemySpeed = 100;

// ── Main Game Loop ──────────────────────────────────────────────────────────
function main() {
  var now = Date.now();
  var dt = (now - lastTime) / 1000.0;
  update(dt);
  render();
  lastTime = now;
  requestAnimFrame(main);
}

// ── UPDATE (override in your game) ──────────────────────────────────────────
function update(dt) {
  gameTime += dt;
  handleInput(dt);
  updateEntities(dt);
  checkCollisions();
  if (scoreEl) scoreEl.innerHTML = score;
}

function handleInput(dt) {
  if (input.isDown('DOWN') || input.isDown('s')) {
    player.pos[1] += playerSpeed * dt;
  }
  if (input.isDown('UP') || input.isDown('w')) {
    player.pos[1] -= playerSpeed * dt;
  }
  if (input.isDown('LEFT') || input.isDown('a')) {
    player.pos[0] -= playerSpeed * dt;
  }
  if (input.isDown('RIGHT') || input.isDown('d')) {
    player.pos[0] += playerSpeed * dt;
  }
}

function updateEntities(dt) {
  if (player.sprite) player.sprite.update(dt);
  for (var i = 0; i < bullets.length; i++) {
    var b = bullets[i];
    switch (b.dir) {
      case 'up':    b.pos[1] -= bulletSpeed * dt; break;
      case 'down':  b.pos[1] += bulletSpeed * dt; break;
      default:      b.pos[0] += bulletSpeed * dt;
    }
    if (b.pos[1] < 0 || b.pos[1] > canvas.height || b.pos[0] > canvas.width) {
      bullets.splice(i, 1);
      i--;
    }
  }
  for (var i = 0; i < enemies.length; i++) {
    enemies[i].pos[0] -= enemySpeed * dt;
    if (enemies[i].sprite) enemies[i].sprite.update(dt);
    if (enemies[i].pos[0] + (enemies[i].sprite ? enemies[i].sprite.size[0] : 0) < 0) {
      enemies.splice(i, 1);
      i--;
    }
  }
  for (var i = 0; i < explosions.length; i++) {
    explosions[i].sprite.update(dt);
    if (explosions[i].sprite.done) {
      explosions.splice(i, 1);
      i--;
    }
  }
}

// ── Collision Helpers ───────────────────────────────────────────────────────
function collides(x, y, r, b, x2, y2, r2, b2) {
  return !(r <= x2 || x > r2 || b <= y2 || y > b2);
}

function boxCollides(pos, size, pos2, size2) {
  return collides(
    pos[0], pos[1],
    pos[0] + size[0], pos[1] + size[1],
    pos2[0], pos2[1],
    pos2[0] + size2[0], pos2[1] + size2[1],
  );
}

function checkCollisions() {
  checkPlayerBounds();
}

function checkPlayerBounds() {
  if (player.pos[0] < 0) player.pos[0] = 0;
  else if (player.sprite && player.pos[0] > canvas.width - player.sprite.size[0]) {
    player.pos[0] = canvas.width - player.sprite.size[0];
  }
  if (player.pos[1] < 0) player.pos[1] = 0;
  else if (player.sprite && player.pos[1] > canvas.height - player.sprite.size[1]) {
    player.pos[1] = canvas.height - player.sprite.size[1];
  }
}

// ── RENDER (override in your game) ──────────────────────────────────────────
function render() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!isGameOver && player.sprite) {
    renderEntity(player);
  }
  renderEntities(bullets);
  renderEntities(enemies);
  renderEntities(explosions);
}

function renderEntities(list) {
  for (var i = 0; i < list.length; i++) {
    renderEntity(list[i]);
  }
}

function renderEntity(entity) {
  if (!entity.sprite) return;
  ctx.save();
  ctx.translate(entity.pos[0], entity.pos[1]);
  entity.sprite.render(ctx);
  ctx.restore();
}

// ── Game Over / Reset ───────────────────────────────────────────────────────
function gameOver() {
  isGameOver = true;
}

function reset() {
  isGameOver = false;
  gameTime = 0;
  score = 0;
  enemies = [];
  bullets = [];
  explosions = [];
  player.pos = [50, canvas.height / 2];
}

// ── Init: wire your sprites/images here, then call main() ───────────────────
// Example:
//   resources.load(['img/sprites.png']);
//   resources.onReady(function () {
//     player.sprite = new Sprite('img/sprites.png', [0, 0], [39, 39], 16, [0, 1]);
//     scoreEl = document.getElementById('score');
//     reset();
//     lastTime = Date.now();
//     main();
//   });

// ── Runtime Error Boundary ───────────────────────────────────────────────────
// Any uncaught runtime error paints the error stack on screen instead of
// leaving a plain black canvas. Injected into the golden engine itself.
(function () {
  function paintRuntimeError(text, color) {
    var overlay = document.getElementById('hysa-error-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'hysa-error-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0b0e14;color:' + color + ';font:12px/1.5 ui-monospace,Consolas,monospace;padding:24px;overflow:auto;white-space:pre-wrap';
      document.body.appendChild(overlay);
    }
    overlay.textContent = text;
  }
  window.addEventListener('error', function (ev) {
    paintRuntimeError('[Runtime Error]\n' + ((ev.error && ev.error.stack) || ev.message || 'Unknown runtime error'), '#ff6b6b');
  });
  window.addEventListener('unhandledrejection', function (ev) {
    paintRuntimeError('[Unhandled Rejection]\n' + ((ev.reason && (ev.reason.stack || ev.reason.message)) || String(ev.reason || ev)), '#fbbf24');
    ev.preventDefault();
  });
  // Frame-level guard: a per-frame throw must not silently kill the loop.
  var __hysaMain = main;
  main = function () {
    try {
      __hysaMain();
    } catch (err) {
      paintRuntimeError('[Runtime Error]\n' + ((err && err.stack) || (err && err.message) || String(err)), '#ff6b6b');
    }
  };
})();
