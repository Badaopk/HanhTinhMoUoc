=// =================================================================
// --- SERVER TRUNG TÂM: HÀNH TINH MƠ ƯỚC (ALL-IN-ONE) ---
// =================================================================
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require("socket.io");
const session = require('express-session');
const bcrypt = require('bcrypt');

// --- IMPORT DỮ LIỆU ---
// 1. Dữ liệu câu hỏi (Toán, Tiếng Việt, v.v...)
const { tests, maths } = require('./question-data.js');
// 2. Logic Cờ Tỷ Phú (Bắt buộc phải có file monopoly-logic.js)
const MonopolyGame = require('./monopoly-logic.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

// --- CẤU HÌNH MIDDLEWARE ---
const sessionMiddleware = session({
    secret: 'hanh-tinh-mo-uoc-super-secret-key',
    resave: false,
    saveUninitialized: true,
    cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000 } // 1 ngày
});
app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);

app.use(express.json());
app.use(express.static(__dirname));

// --- CƠ SỞ DỮ LIỆU TẠM (RAM) ---
const users = {};
const saltRounds = 10;

// --- BIẾN TOÀN CỤC CHO CÁC GAME ---
const waitingPlayers = { chess: null, caro: null }; // Hàng chờ Cờ Vua, Caro
const mathWaitingPlayers = {};                      // Hàng chờ Toán
const gameRooms = {};                               // Phòng chơi Toán/Cờ
const monopolyGames = {};                           // Phòng chơi Tỷ Phú

// --- [HỆ THỐNG] TỰ ĐỘNG TẠO TÀI KHOẢN ADMIN ---
async function initAdmin() {
    try {
        if (!users['Admin']) {
            const adminPass = await bcrypt.hash("Quoc2007@", saltRounds);
            users['Admin'] = { 
                username: 'Admin', 
                password: adminPass, 
                role: 'admin',
                // Thêm buildLevel vào progress
                progress: { chessLevel: 100, caroLevel: 50, shapeLevel: 50, buildLevel: 100, score: 999999 },
                history: []
            };
            console.log("✅ [SYSTEM] Admin Ready");
        }
    } catch (e) { console.error(e); }
}
initAdmin();
// =================================================================
// --- API ROUTES: TÀI KHOẢN & HỆ THỐNG ---
// =================================================================

// 1. Đăng ký Phụ huynh
app.post('/api/register/parent', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ message: 'Thiếu thông tin.' });
    if (users[username]) return res.status(400).json({ message: 'Tên đã tồn tại.' });

    const hashedPassword = await bcrypt.hash(password, saltRounds);
    const parentCode = `PH${Date.now().toString().slice(-6)}`;
    users[username] = { username, password: hashedPassword, role: 'parent', parentCode, children: [] };
    
    res.json({ message: `Đăng ký thành công! Mã: <strong>${parentCode}</strong>` });
});

// 2. Đăng ký Bé (Full chỉ số)
app.post('/api/register/child', async (req, res) => {
    const { username, password, parentCode } = req.body;
    const parent = Object.values(users).find(u => u.role === 'parent' && u.parentCode === parentCode);
    if (!parent) return res.status(400).json({ message: 'Mã phụ huynh sai.' });
    if (users[username]) return res.status(400).json({ message: 'Tên bé đã tồn tại.' });

    const hashedPassword = await bcrypt.hash(password, saltRounds);
    users[username] = { 
        username, 
        password: hashedPassword, 
        role: 'child', 
        parent: parent.username, 
        history: [],
        // Khởi tạo bảng thành tích đầy đủ cho tất cả game
        progress: {
            chessLevel: 1,
            caroLevel: 1,
            shapeLevel: 1,      // Game Tạo Hình
            memoryLevel: 1,     // Game Ghi Nhớ
            englishLevel: 1,    // Game Tiếng Anh
            score: 0
        }
    };
    parent.children.push(username);
    res.json({ message: 'Tạo tài khoản bé thành công!' });
});

// 3. Đăng nhập
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    const user = users[username];
    if (!user || !await bcrypt.compare(password, user.password)) {
        return res.status(401).json({ message: 'Sai tên hoặc mật khẩu.' });
    }
    req.session.user = { username: user.username, role: user.role };
    res.json({ message: 'Đăng nhập thành công!', user: { username: user.username, role: user.role } });
});

// 4. Lấy thông tin & Tiến độ
app.get('/api/user/progress', (req, res) => {
    if (!req.session.user) return res.status(401).json({ message: 'Chưa đăng nhập' });
    const user = users[req.session.user.username];
    if (!user) return res.status(404).json({ message: 'Lỗi tài khoản' });
    
    // Đảm bảo dữ liệu không bị thiếu
    user.progress = user.progress || {};
    if (!user.progress.chessLevel) user.progress.chessLevel = 1;
    if (!user.progress.shapeLevel) user.progress.shapeLevel = 1;
    if (!user.progress.score) user.progress.score = 0;

    res.json(user.progress);
});

// 5. Dashboard Phụ Huynh
app.get('/api/parent/dashboard', (req, res) => {
    if (!req.session.user || req.session.user.role !== 'parent') return res.status(401).json({ message: 'Cấm' });
    const parent = users[req.session.user.username];
    const childrenData = parent.children.map(childName => ({
        username: childName,
        history: users[childName].history || [],
        progress: users[childName].progress || {}
    }));
    res.json({ parentCode: parent.parentCode, children: childrenData });
});

// =================================================================
// --- API ROUTES: XỬ LÝ GAME (SINGLE PLAYER / API BASED) ---
// =================================================================
app.post('/api/game/build-win', (req, res) => {
    if (!req.session.user) return res.status(401).json({ message: 'Chưa đăng nhập' });
    const user = users[req.session.user.username];
    
    // Đảm bảo dữ liệu tồn tại
    user.progress = user.progress || {};
    const currentLvl = user.progress.buildLevel || 1;
    
    if (currentLvl < 100) { // Max 100 cấp
        user.progress.buildLevel = currentLvl + 1;
        user.progress.score = (user.progress.score || 0) + 30; // Cộng 30 điểm mỗi màn
        
        if (!user.history) user.history = [];
        user.history.unshift({ activity: `Kiến trúc sư (Cấp ${currentLvl})`, timestamp: Date.now() });
        
        res.json({ success: true, newLevel: user.progress.buildLevel, message: "Xây dựng thành công!" });
    } else {
        res.json({ success: true, newLevel: 100, message: "Bạn là Kiến Trúc Sư vĩ đại nhất!" });
    }
});
// 1. Cập nhật Thắng Cờ Vua
app.post('/api/game/chess-win', (req, res) => {
    if (!req.session.user) return res.status(401).json({ message: 'Chưa đăng nhập' });
    const user = users[req.session.user.username];
    
    let msg = "Thắng trận!";
    if (user.progress.chessLevel < 100) {
        user.progress.chessLevel++;
        msg = `Thăng cấp ${user.progress.chessLevel}!`;
    }
    
    const points = 50 + (user.progress.chessLevel * 2);
    user.progress.score += points;

    if (!user.history) user.history = [];
    user.history.unshift({ activity: `Thắng Cờ Vua (Cấp ${user.progress.chessLevel})`, timestamp: Date.now() });

    res.json({ newLevel: user.progress.chessLevel, newScore: user.progress.score, message: msg });
});

// 2. Cập nhật Thắng Game Tạo Hình (Shape)
app.post('/api/game/shape-win', (req, res) => {
    if (!req.session.user) return res.status(401).json({ message: 'Chưa đăng nhập' });
    const user = users[req.session.user.username];
    
    const currentLvl = user.progress.shapeLevel || 1;
    if (currentLvl < 50) {
        user.progress.shapeLevel++;
        user.progress.score += 20;
        if (!user.history) user.history = [];
        user.history.unshift({ activity: `Thợ Xây Nhí (Cấp ${currentLvl})`, timestamp: Date.now() });
        res.json({ success: true, newLevel: user.progress.shapeLevel, message: "Lên cấp thành công!" });
    } else {
        res.json({ success: true, newLevel: currentLvl, message: "Đã Max Cấp!" });
    }
});

// 3. Lấy đề Bài Kiểm Tra
app.get('/api/test', (req, res) => {
    const { subject, grade } = req.query; 
    // Lấy câu hỏi từ question-data.js (đảm bảo file này có export tests)
    const allQuestions = tests[subject]?.[`grade${grade}`]?.['easy'] || 
                         tests[subject]?.[`grade${grade}`]?.['medium'] || [];

    if (allQuestions.length === 0) return res.status(404).json({ message: 'Chưa có đề.' });
    
    const shuffled = [...allQuestions].sort(() => 0.5 - Math.random()).slice(0, 10);
    req.session.currentTestAnswers = {};
    shuffled.forEach(q => req.session.currentTestAnswers[q.id] = q.correct);

    res.json(shuffled.map(({ correct, ...rest }) => rest));
});

// 4. Nộp Bài Kiểm Tra
app.post('/api/submit-test', (req, res) => {
    const userAnswers = req.body.answers;
    const correctAnswers = req.session.currentTestAnswers;
    if (!correctAnswers) return res.status(400).json({ message: 'Lỗi phiên làm bài.' });

    let score = 0;
    Object.keys(userAnswers).forEach(qid => {
        if (userAnswers[qid] === correctAnswers[qid]) score++;
    });

    if (req.session.user) {
        const user = users[req.session.user.username];
        if (user) {
            user.history.unshift({ activity: `Làm bài kiểm tra: ${score}/10 điểm`, timestamp: Date.now() });
            user.progress.score += score * 10;
        }
    }
    res.json({ score, message: `Bạn được ${score}/10 điểm!` });
});

// =================================================================
// --- SOCKET.IO: REAL-TIME GAME (MULTIPLAYER) ---
// =================================================================
io.on('connection', (socket) => {
    console.log(`[+] User kết nối: ${socket.id}`);
    const username = socket.request.session.user?.username || `Khách_${socket.id.slice(0,4)}`;

    // --- GAME 1: CỜ VUA / CARO (PVP) ---
    socket.on('findMatch', (gameType) => { 
        if (!['chess', 'caro'].includes(gameType)) return;
        socket.data.gameType = gameType;

        if (waitingPlayers[gameType]) {
            const opponent = waitingPlayers[gameType];
            waitingPlayers[gameType] = null; // Ghép cặp thành công

            const room = `${gameType}_${socket.id}_${opponent.id}`;
            socket.join(room);
            opponent.join(room);
            
            gameRooms[room] = { type: gameType, players: [socket.id, opponent.id] };

            io.to(socket.id).emit('matchFound', { room, role: 'w' }); // Người tìm sau đi trước (hoặc tùy chỉnh)
            io.to(opponent.id).emit('matchFound', { room, role: 'b' });
        } else {
            waitingPlayers[gameType] = socket;
            socket.emit('waitingForOpponent');
        }
    });

    socket.on('move', (data) => {
        socket.to(data.room).emit('opponentMove', data.move);
    });

    // --- GAME 2: TOÁN HỌC (ĐỐI KHÁNG) ---
    socket.on('findMathMatch', ({ grade }) => {
        socket.data.grade = grade;
        
        if (mathWaitingPlayers[grade]) {
            const opponent = mathWaitingPlayers[grade];
            delete mathWaitingPlayers[grade];

            const room = `math_${grade}_${socket.id}_${opponent.id}`;
            socket.join(room);
            opponent.join(room);

            const p1Name = username;
            const p2Name = opponent.request.session.user?.username || "Đối thủ";

            gameRooms[room] = {
                type: 'math', grade, round: 0,
                players: {
                    [socket.id]: { name: p1Name, score: 0 },
                    [opponent.id]: { name: p2Name, score: 0 }
                }
            };

            io.to(room).emit('matchFound', { room, players: gameRooms[room].players });
            startMathRound(room);
        } else {
            mathWaitingPlayers[grade] = socket;
            socket.emit('statusUpdate', { message: `Đang tìm đối thủ Toán lớp ${grade}...` });
        }
    });

    socket.on('submitAnswer', ({ room, answer }) => {
        const roomState = gameRooms[room];
        if (!roomState || roomState.players[socket.id].answered) return;

        roomState.players[socket.id].answered = true;
        if (answer == roomState.correctAnswer) {
            roomState.players[socket.id].score += 10;
        }

        const allDone = Object.values(roomState.players).every(p => p.answered);
        if (allDone) {
            io.to(room).emit('answerResult', { correctAnswer: roomState.correctAnswer });
            io.to(room).emit('roundResult', { players: roomState.players });
            setTimeout(() => startMathRound(room), 2000);
        }
    });

    // --- GAME 3: CỜ TỶ PHÚ (MONOPOLY) ---
    socket.on('joinMonopoly', () => {
        const roomName = 'monopoly_lobby';
        socket.join(roomName);
        
        if (!monopolyGames[roomName]) {
            monopolyGames[roomName] = new MonopolyGame(roomName);
        }
        
        const game = monopolyGames[roomName];
        // Tránh trùng lặp người chơi
        const existingPlayer = game.players.find(p => p.username === username);
        if (!existingPlayer) {
            game.addPlayer(socket.id, username);
        } else {
            existingPlayer.id = socket.id; 
        }

        io.to(roomName).emit('monopolyUpdate', {
            players: game.players,
            boardState: game.boardState,
            logs: game.logs,
            turnIndex: game.turnIndex,
            gameState: game.state
        });
    });

    socket.on('startMonopoly', () => {
        const roomName = 'monopoly_lobby';
        const game = monopolyGames[roomName];
        if (game && game.startGame()) {
             io.to(roomName).emit('monopolyUpdate', {
                players: game.players, boardState: game.boardState, logs: game.logs,
                turnIndex: game.turnIndex, gameState: game.state
            });
            io.to(roomName).emit('notification', "Game đã bắt đầu!");
        }
    });

    socket.on('rollDice', () => {
        const roomName = 'monopoly_lobby';
        const game = monopolyGames[roomName];
        if (!game || game.getCurrentPlayer().id !== socket.id) return;

        const dice = game.rollDice();
        io.to(roomName).emit('diceRolled', dice); 

        setTimeout(() => {
            const moveResult = game.movePlayer(dice.total);
            const landingResult = game.handleLanding(moveResult.newPos);

            io.to(roomName).emit('monopolyUpdate', {
                players: game.players, boardState: game.boardState,
                logs: game.logs, turnIndex: game.turnIndex, gameState: game.state
            });

            if (landingResult.action === 'buy') {
                socket.emit('askBuyProperty', { pos: moveResult.newPos });
            } else {
                socket.emit('enableEndTurn');
            }
            io.to(roomName).emit('notification', landingResult.message);
        }, 1000);
    });

    socket.on('confirmBuy', ({ confirm }) => {
        const roomName = 'monopoly_lobby';
        const game = monopolyGames[roomName];
        if (!game || game.getCurrentPlayer().id !== socket.id) return;

        if (confirm) {
            const success = game.buyProperty(game.getCurrentPlayer().position);
            if (success) io.to(roomName).emit('notification', "Đã mua thành công!");
            else socket.emit('notification', "Không đủ tiền!");
        }
        
        io.to(roomName).emit('monopolyUpdate', {
            players: game.players, boardState: game.boardState, logs: game.logs
        });
        socket.emit('enableEndTurn');
    });

    socket.on('endTurn', () => {
        const roomName = 'monopoly_lobby';
        const game = monopolyGames[roomName];
        if (!game || game.getCurrentPlayer().id !== socket.id) return;

        game.nextTurn();
        io.to(roomName).emit('monopolyUpdate', { turnIndex: game.turnIndex, logs: game.logs });
    });

    // --- XỬ LÝ NGẮT KẾT NỐI ---
    socket.on('disconnecting', () => {
        // Xóa khỏi hàng chờ Chess/Caro
        if (socket.data.gameType && waitingPlayers[socket.data.gameType] === socket) {
            waitingPlayers[socket.data.gameType] = null;
        }
        // Xóa khỏi hàng chờ Toán
        if (socket.data.grade && mathWaitingPlayers[socket.data.grade] === socket) {
            delete mathWaitingPlayers[socket.data.grade];
        }
        // Báo đối thủ trong phòng riêng
        for (const room of socket.rooms) {
            if (room !== socket.id && gameRooms[room]) {
                socket.to(room).emit('opponentLeft');
                delete gameRooms[room];
            }
        }
    });
});

// Hàm hỗ trợ game Toán (Random câu hỏi)
function startMathRound(room) {
    const state = gameRooms[room];
    if (!state) return;
    if (state.round >= 10) { // 10 vòng
        io.to(room).emit('gameOver', { players: state.players });
        delete gameRooms[room];
        return;
    }

    state.round++;
    Object.values(state.players).forEach(p => p.answered = false);

    // Lấy câu hỏi từ question-data.js (fallback về grade1 nếu lỗi)
    const questionBank = maths[`grade${state.grade}`] || maths['grade1']; 
    const qData = questionBank[Math.floor(Math.random() * questionBank.length)];
    state.correctAnswer = qData.correct;

    io.to(room).emit('newQuestion', {
        round: state.round,
        question: qData.q,
        options: qData.a
    });
}

server.listen(PORT, () => {
    console.log(`🚀 Server Ultimate đang chạy tại http://localhost:${PORT}`);
});