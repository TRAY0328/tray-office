#!/usr/bin/env node
/* tray-doc — `tray-point doc ...` 의 별칭 (코글 문서 전용 명령) */
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');
const r = spawnSync(process.execPath, [path.join(__dirname, 'tray-point.js'), 'doc', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status == null ? 1 : r.status);
