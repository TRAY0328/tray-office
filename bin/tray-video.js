#!/usr/bin/env node
/* tray-video — `tray-point video ...` 의 별칭 (TRAY Cut 영상 프로젝트 전용 명령) */
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');
const r = spawnSync(process.execPath, [path.join(__dirname, 'tray-point.js'), 'video', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status == null ? 1 : r.status);
