/** node-pty の Mac 用の補助プログラムは、実行できる印が落ちたまま配られている。 */
import { chmodSync, globSync } from 'node:fs';

for (const file of globSync('node_modules/node-pty/prebuilds/darwin-*/spawn-helper')) chmodSync(file, 0o755);
