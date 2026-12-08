/**
 * Start-up for development on the PC, without Docker.
 *
 *   npm run dev
 *
 * It exists for a concrete reason: `data/` may be the SAME folder a
 * container mounts. Starting the server here
 * against `data/` while the container runs would open the same SQLite file
 * from two processes, a well-known way to corrupt the
 * database.
 *
 * That is why the development server writes to `data-dev/`, which is shared
 * with nobody and kept out of the repository. It can be deleted at any time:
 * on the next start it is created again with the admin user below.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

process.env.DATA_DIR ??= path.join(root, 'data-dev');
process.env.PORT ??= '3458';
process.env.ADMIN_USER ??= 'admin';
process.env.ADMIN_PASSWORD ??= 'development';
process.env.BASE_URL ??= `http://localhost:${process.env.PORT}`;
process.env.SECURE_COOKIES ??= 'false';

console.log(`[dev] data in ${process.env.DATA_DIR}`);
console.log(`[dev] user "${process.env.ADMIN_USER}", password "${process.env.ADMIN_PASSWORD}"`);

await import('../server/index.js');
