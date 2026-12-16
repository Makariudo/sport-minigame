const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

app.use(express.static(path.join(__dirname, 'public')));

// Paramètres de la salle (modifiables via l'écran Admin)
let gameConfig = {
  roomCode: '2026',
  adminPin: '4444',
  distanceGoal: 100,
  // Lien de la présentation AhaSlides vers laquelle renvoyer les joueurs en fin de course.
  // La variable d'environnement AHASLIDES_URL (sur Render) remplace ce lien si elle est définie.
  ahaslidesUrl: /^https:\/\//.test(process.env.AHASLIDES_URL || '') ? process.env.AHASLIDES_URL : 'https://ahaslides.com/1VCYS'
};

let raceState = {
  status: 'LOBBY', // LOBBY | COUNTDOWN | RACING | FINISHED
  startTime: null,
  players: {}
};

const SPRITE_PALETTES = [
  { skin: '#ffcc99', jersey: '#0055ff', shorts: '#ffffff', band: '#ff2222' },
  { skin: '#f1c27d', jersey: '#e60012', shorts: '#111111', band: '#ffd700' },
  { skin: '#ffdbac', jersey: '#00a859', shorts: '#ffffff', band: '#ff8800' },
  { skin: '#c68642', jersey: '#ffaa00', shorts: '#003399', band: '#ffffff' },
  { skin: '#8d5524', jersey: '#9900cc', shorts: '#222222', band: '#00ffff' },
  { skin: '#ffdfbf', jersey: '#00bcd4', shorts: '#1a1a1a', band: '#ff0055' }
];

const ACCESSORIES = ['band', 'cap', 'shades', 'crown', 'none'];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

// Chaque joueur reçoit sa propre copie : la personnaliser ne touche pas les autres
function pickPalette() {
  return { ...SPRITE_PALETTES[Object.keys(raceState.players).length % SPRITE_PALETTES.length] };
}

function getSortedPlayers() {
  return Object.values(raceState.players).sort((a, b) => {
    if (a.finishedAt && b.finishedAt) return a.finishedAt - b.finishedAt;
    if (a.finishedAt) return -1;
    if (b.finishedAt) return 1;
    return b.distance - a.distance;
  });
}

io.on('connection', (socket) => {
  socket.emit('sync_state', {
    status: raceState.status,
    players: getSortedPlayers()
  });

  // Authentification Joueur (Pseudo AhaSlides + Code Salle)
  socket.on('join_player', ({ name, roomCode }) => {
    const cleanName = (name || '').trim().slice(0, 16);
    if (!cleanName) {
      return socket.emit('join_error', 'ENTRE TON PSEUDO AHASLIDES !');
    }
    if ((roomCode || '').trim().toUpperCase() !== gameConfig.roomCode.toUpperCase()) {
      return socket.emit('join_error', 'CODE DE SALLE INCORRECT !');
    }

    raceState.players[socket.id] = {
      id: socket.id,
      name: cleanName,
      palette: pickPalette(),
      accessory: 'band',
      distance: 0,
      speed: 0,
      finishedAt: null,
      rank: null,
      isBot: false
    };

    socket.emit('join_success', {
      player: raceState.players[socket.id],
      status: raceState.status
    });
  });

  // Vestiaire : maillot, short, accessoire et sa couleur
  socket.on('player_customize', (look) => {
    const player = raceState.players[socket.id];
    if (!player || !look || typeof look !== 'object') return;
    ['jersey', 'shorts', 'band'].forEach(key => {
      if (typeof look[key] === 'string' && HEX_COLOR.test(look[key])) {
        player.palette[key] = look[key];
      }
    });
    if (ACCESSORIES.includes(look.accessory)) player.accessory = look.accessory;
  });

  // Pas alterné Gauche / Droite
  socket.on('player_step', () => {
    const player = raceState.players[socket.id];
    if (!player || raceState.status !== 'RACING' || player.finishedAt) return;

    player.speed = Math.min(player.speed + 2.2, 14);
    player.distance = Math.min(gameConfig.distanceGoal, player.distance + 0.75);

    if (player.distance >= gameConfig.distanceGoal && !player.finishedAt) {
      player.finishedAt = Date.now() - raceState.startTime;
      const finishedCount = Object.values(raceState.players).filter(p => p.finishedAt).length;
      player.rank = finishedCount;

      socket.emit('player_finished', {
        rank: player.rank,
        time: (player.finishedAt / 1000).toFixed(2)
      });
    }
  });

  // --- COMMANDES ANIMATEUR (ÉCRAN GÉANT) ---
  socket.on('admin_auth', ({ pin }) => {
    if (pin === gameConfig.adminPin) {
      socket.emit('admin_authenticated', gameConfig);
    } else {
      socket.emit('join_error', 'PIN ADMIN INCORRECT');
    }
  });

  socket.on('admin_update_room', ({ roomCode }) => {
    if (roomCode) {
      gameConfig.roomCode = roomCode.trim().toUpperCase();
      io.emit('config_updated', { roomCode: gameConfig.roomCode });
    }
  });

  socket.on('admin_add_bots', ({ count }) => {
    const botNames = ['BLAST_91', 'SEGA_KID', 'SONIC_FR', 'AXEL_RAGE', 'SHINOBI', 'GOLDEN_AXE', 'ALTERED', 'STREETS', 'ECCO_16', 'VECTOR'];
    for (let i = 0; i < (count || 10); i++) {
      const id = 'bot_' + Math.random().toString(36).slice(2, 8);
      const baseName = botNames[i % botNames.length] + '_' + (Object.keys(raceState.players).length + 1);
      raceState.players[id] = {
        id,
        name: baseName,
        palette: pickPalette(),
        accessory: ACCESSORIES[Math.floor(Math.random() * 4)],
        distance: 0,
        speed: 0,
        finishedAt: null,
        rank: null,
        isBot: true,
        botSkill: 0.45 + Math.random() * 0.45
      };
    }
  });

  socket.on('admin_start_race', () => {
    if (raceState.status === 'COUNTDOWN' || raceState.status === 'RACING') return;
    Object.values(raceState.players).forEach(p => {
      p.distance = 0;
      p.speed = 0;
      p.finishedAt = null;
      p.rank = null;
    });

    raceState.status = 'COUNTDOWN';
    io.emit('race_countdown', { seconds: 3 });

    setTimeout(() => {
      raceState.status = 'RACING';
      raceState.startTime = Date.now();
      io.emit('race_go');
    }, 3200);
  });

  socket.on('admin_reset_race', () => {
    raceState.status = 'LOBBY';
    raceState.startTime = null;
    Object.values(raceState.players).forEach(p => {
      p.distance = 0;
      p.speed = 0;
      p.finishedAt = null;
      p.rank = null;
    });
    io.emit('race_reset');
  });

  socket.on('disconnect', () => {
    delete raceState.players[socket.id];
  });
});

// Boucle serveur 20 Hz (50ms)
setInterval(() => {
  const playersList = Object.values(raceState.players);

  if (raceState.status === 'RACING') {
    let allFinished = playersList.length > 0;

    playersList.forEach(p => {
      p.speed = Math.max(0, p.speed * 0.85);

      if (p.isBot && !p.finishedAt) {
        if (Math.random() < p.botSkill) {
          p.speed = Math.min(p.speed + 2.0, 13);
          p.distance = Math.min(gameConfig.distanceGoal, p.distance + 0.72);
        }
        if (p.distance >= gameConfig.distanceGoal) {
          p.finishedAt = Date.now() - raceState.startTime;
          p.rank = playersList.filter(x => x.finishedAt).length;
        }
      }

      if (!p.finishedAt) allFinished = false;
    });

    if (allFinished) {
      raceState.status = 'FINISHED';
      io.emit('race_finished', { leaderboard: getSortedPlayers(), ahaslidesUrl: gameConfig.ahaslidesUrl });
    }
  }

  io.emit('tick', {
    status: raceState.status,
    elapsed: raceState.startTime ? ((Date.now() - raceState.startTime) / 1000).toFixed(2) : '0.00',
    players: getSortedPlayers()
  });
}, 50);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Mega Sprint 16-Bit WebSocket actif sur http://localhost:${PORT}`);
});
