// Endpoint d'envoi du formulaire de contact.
//
// Remplace EmailJS : les identifiants vivent ici, côté serveur, au lieu d'être
// substitués dans le bundle où n'importe qui pouvait les relire. Le honeypot et
// la limitation de débit sont donc appliqués à un endroit que le client ne peut
// pas contourner en sautant le navigateur.
//
// nginx proxifie /api/contact vers ce processus sur 127.0.0.1 ; il n'écoute
// jamais sur une interface publique.

import http from 'node:http';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { clientIp, createSendBudget, isSameOrigin, parsePort, rateLimitKey, validate } from './lib.js';

// Chargé ici plutôt que via `node --env-file` : PM2 ne lit pas les .env, et le
// chemin est résolu depuis ce fichier, donc indépendant du dossier de lancement.
// Les variables déjà présentes dans l'environnement gardent la priorité.
if (typeof process.loadEnvFile !== 'function') {
    console.error(`[contact] Node ${process.version} trop ancien — 20.12 minimum`);
    process.exit(1);
}
try {
    process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url)));
} catch (err) {
    if (err.code !== 'ENOENT') throw err;
}

const port = (name, fallback) => {
    const value = parsePort(process.env[name], fallback);
    if (value === null) {
        console.error(`[contact] ${name} invalide : « ${process.env[name]} »`);
        process.exit(1);
    }
    return value;
};

const PORT = port('PORT', 8081);
// Pas de valeur par défaut pour l'hôte : le fournisseur dépend du compte
// d'envoi retenu (voir README). Mieux vaut refuser de démarrer que pointer
// silencieusement vers un serveur sur lequel on ne peut pas s'authentifier.
const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = port('SMTP_PORT', 465);
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const CONTACT_TO = process.env.CONTACT_TO || SMTP_USER;
const ALLOWED_ORIGINS = new Set(
    (process.env.ALLOWED_ORIGIN || 'https://valentincombier.com,https://www.valentincombier.com')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
);

for (const [name, value] of Object.entries({ SMTP_HOST, SMTP_USER, SMTP_PASS })) {
    if (!value) {
        console.error(`[contact] ${name} manquant — voir .env.example`);
        process.exit(1);
    }
}

const MAX_BODY_BYTES = 16 * 1024;
const COOLDOWN_MS = 5 * 60 * 1000;
// Après un échec, délai court : le visiteur peut corriger sa saisie, mais pas
// enchaîner les connexions SMTP.
const FAILURE_COOLDOWN_MS = 10 * 1000;
// Largement au-dessus du trafic d'un portfolio, et sous les quotas d'envoi
// d'OVH comme de Gmail.
const sendBudget = createSendBudget(20, 60 * 60 * 1000);

// Délais courts : avec ceux de nodemailer par défaut (2 min pour la connexion),
// le visiteur aurait abandonné depuis longtemps quand le message finirait par
// partir. Hors 465, STARTTLS est exigé : sinon nodemailer s'authentifierait en
// clair si le serveur ne le proposait pas.
const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    requireTLS: SMTP_PORT !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
});

// ---------------------------------------------------------------------------
// Limitation par IP
// ---------------------------------------------------------------------------

// Une Map en mémoire suffit : un seul processus, et un redémarrage qui remet le
// compteur à zéro n'est pas un problème pour un formulaire de contact.
const lastSeen = new Map();

const pruneLastSeen = () => {
    const cutoff = Date.now() - COOLDOWN_MS;
    for (const [key, at] of lastSeen) {
        if (at < cutoff) lastSeen.delete(key);
    }
};
setInterval(pruneLastSeen, COOLDOWN_MS).unref();

// Borne la mémoire face à des IP qui changent à chaque requête. La Map garde
// l'ordre d'insertion : la première clé est la plus ancienne.
const LAST_SEEN_MAX = 10_000;
const rememberIp = (key, at) => {
    lastSeen.delete(key);
    if (lastSeen.size >= LAST_SEEN_MAX) pruneLastSeen();
    if (lastSeen.size >= LAST_SEEN_MAX) lastSeen.delete(lastSeen.keys().next().value);
    lastSeen.set(key, at);
};

// ---------------------------------------------------------------------------
// Serveur
// ---------------------------------------------------------------------------

// `close` : le corps de la requête n'a pas été lu, on ne réutilise pas la connexion.
const send = (res, status, payload, close = false) => {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        ...(close && { Connection: 'close' }),
    });
    res.end(body);
};

const readBody = (req) =>
    new Promise((resolve, reject) => {
        let size = 0;
        let tooLarge = false;
        const chunks = [];

        // Pas de destroy ici : la réponse 413 doit pouvoir partir. Le reste du
        // corps est ignoré, et Connection: close ferme la socket ensuite.
        req.on('data', (chunk) => {
            if (tooLarge) return;
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                tooLarge = true;
                chunks.length = 0;
                reject(Object.assign(new Error('body too large'), { tooLarge: true }));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });

// Renvoie true quand le créneau de l'IP doit être conservé en entier : message
// envoyé, ou bot piégé par le honeypot. Sinon le créneau est raccourci à
// FAILURE_COOLDOWN_MS.
const handleContact = async (req, res) => {
    let body;
    try {
        body = JSON.parse(await readBody(req));
    } catch (err) {
        if (err.tooLarge) {
            console.warn('[contact] rejet : corps trop volumineux');
            send(res, 413, { error: 'Message trop volumineux.' }, true);
        } else {
            // err.code : ECONNRESET quand le client coupe en cours d'envoi.
            console.warn('[contact] rejet : corps illisible', err.code ?? err.name);
            send(res, 400, { error: 'Requête invalide.' });
        }
        return false;
    }

    // Un textarea soumis encode chaque retour à la ligne en CRLF alors que son
    // maxLength les compte pour un caractère : sans ça, un message à la limite
    // côté navigateur la dépasserait ici.
    if (typeof body?.message === 'string') {
        body.message = body.message.replace(/\r\n?/g, '\n');
    }

    const problem = validate(body);
    if (problem) {
        // Le honeypot renvoie un succès : inutile d'apprendre au bot qu'il est repéré.
        if (body?.hp_ignore) {
            console.warn('[contact] rejet : honeypot');
            send(res, 200, { ok: true });
            return true;
        }
        // Le message de validation ne contient aucune saisie du visiteur.
        console.warn('[contact] rejet : validation :', problem);
        send(res, 400, { error: problem });
        return false;
    }

    // 503 : le client affiche alors l'adresse en clair, le visiteur garde un moyen
    // de joindre.
    const token = sendBudget.take();
    if (token === null) {
        console.warn('[contact] rejet : plafond global d\'envois atteint');
        send(res, 503, { error: 'Le formulaire est momentanément indisponible.' });
        return false;
    }

    try {
        await transporter.sendMail({
            from: `"Formulaire portfolio" <${SMTP_USER}>`,
            to: CONTACT_TO,
            // Objet plutôt que chaîne : nodemailer encode le nom, alors qu'une
            // virgule dans une chaîne brute y ajouterait un destinataire.
            replyTo: { name: body.name, address: body.email },
            subject: `Message de ${body.name}`,
            text: `De : ${body.name} <${body.email}>\n\n${body.message}`,
        });
        smtpOk = true;
    } catch (err) {
        sendBudget.refund(token);
        // /health doit aussi tomber si le relais devient injoignable, pas seulement sur un mauvais mot de passe.
        if (['EAUTH', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS'].includes(err.code)) smtpOk = false;
        // code (EAUTH, ETIMEDOUT, EENVELOPE…) et réponse SMTP : sans eux, le
        // message seul ne dit pas si c'est le mot de passe, le réseau ou OVH.
        console.error('[contact] envoi impossible:', err.code, err.responseCode, err.command, err.message);
        send(res, 502, { error: 'Une erreur est survenue, veuillez réessayer plus tard.' });
        return false;
    }

    send(res, 200, { ok: true });
    return true;
};

// Vérifié au démarrage : sans ça, /health répondait ok avec un mot de passe
// SMTP faux, et portfolio-deployer validait un déploiement où chaque envoi
// échoue. Pas d'arrêt du processus en cas d'échec : une panne SMTP passagère
// au démarrage du VPS ferait boucler PM2 jusqu'à ce qu'il abandonne.
let smtpOk = null;
const smtpCheck = transporter.verify().then(
    () => { smtpOk = true; },
    (err) => {
        smtpOk = false;
        console.error('[contact] SMTP injoignable au démarrage:', err.code, err.responseCode, err.message);
    },
);

const route = async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
        // Attend la vérification initiale, pour que le deployer voie le vrai état.
        await smtpCheck;
        return send(res, smtpOk ? 200 : 503, { ok: smtpOk });
    }

    if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' });
        return res.end();
    }

    // Pas d'IP dans ces logs : la mention de confidentialité du site n'en prévoit pas.
    if (!isSameOrigin(req, ALLOWED_ORIGINS)) {
        console.warn('[contact] rejet : Content-Type ou Origin non autorisé');
        return send(res, 415, { error: 'Requête invalide.' }, true);
    }

    // Raccourci : une IP partagée (NAT d'entreprise, CGNAT) bloque ses autres
    // visiteurs 5 min après un envoi ; acceptable vu le trafic d'un portfolio.
    const key = rateLimitKey(clientIp(req));

    const remaining = COOLDOWN_MS - (Date.now() - (lastSeen.get(key) ?? 0));
    if (remaining > 0) {
        console.warn('[contact] rejet : délai par IP');
        const minutes = Math.ceil(remaining / 60000);
        return send(res, 429, {
            error: `Merci de patienter encore ${minutes} minute(s) avant de renvoyer un message.`,
        }, true);
    }

    // Créneau réservé avant le premier `await` : sinon des requêtes simultanées
    // de la même IP passeraient toutes la vérification ci-dessus pendant que le
    // premier envoi est en cours. Si rien n'est parti, il est raccourci à
    // quelques secondes : une erreur de saisie ou une panne SMTP ne coûte pas
    // 5 minutes au visiteur, sans permettre d'enchaîner les envois.
    rememberIp(key, Date.now());
    let keep = false;
    try {
        keep = await handleContact(req, res);
    } catch (err) {
        console.error('[contact] erreur inattendue:', err);
        if (!res.headersSent) send(res, 500, { error: 'Une erreur est survenue.' }, true);
    } finally {
        if (!keep) lastSeen.set(key, Date.now() - COOLDOWN_MS + FAILURE_COOLDOWN_MS);
    }
};

// Filet pour tout ce qui précède le try de `route` (origine, clé d'IP) : sans
// lui, une exception laisserait nginx attendre son 504.
const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
        console.error('[contact] erreur inattendue:', err);
        if (!res.headersSent) send(res, 500, { error: 'Une erreur est survenue.' }, true);
    });
});

// Défauts Node : 60 s pour les en-têtes, 300 s pour la requête. Un body de
// 16 Ko n'a besoin de rien de tel, et une connexion lente ne doit pas traîner.
server.headersTimeout = 10_000;
server.requestTimeout = 30_000;

server.on('error', (err) => {
    console.error('[contact] erreur du serveur:', err.message);
    process.exit(1);
});

process.on('unhandledRejection', (err) => {
    console.error('[contact] promesse rejetée non gérée:', err);
});

// Laisse les envois en cours se terminer avant de quitter (pm2 restart/stop).
const shutdown = (signal) => {
    console.log(`[contact] ${signal} reçu, arrêt`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 20_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, '127.0.0.1', () => {
    console.log(`[contact] à l'écoute sur 127.0.0.1:${PORT}`);
});
