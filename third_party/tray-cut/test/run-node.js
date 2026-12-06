'use strict';
const { runAll } = require('./harness');
require('./unit');
if (!process.env.TRAY_SKIP_MEDIA) require('./media');
if (!process.env.TRAY_SKIP_SERVER) require('./server');
runAll('node 테스트');
