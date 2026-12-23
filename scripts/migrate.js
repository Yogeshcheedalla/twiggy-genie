#!/usr/bin/env node
import { migrate, dialect } from '../src/db/index.js';

const n = await migrate();
console.log(`schema applied to ${dialect()} (${n} statements)`);
