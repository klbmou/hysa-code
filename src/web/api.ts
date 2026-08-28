import { Router } from 'express';
import { getStatus, getConfig, updateConfig, getYoloStatus, setYoloStatus, getFallbackStatus } from './controllers/system.controller.js';
import { getProjectTree, getFileContent, saveFile, getFilePreview, runCommand } from './controllers/files.controller.js';
import { handleChat, handleChatStream, continueChat } from './controllers/chat.controller.js';
import { handleImageGen, handleImageProxy } from './controllers/chat.controller.js';

export const apiRouter = Router();

// To be wired up fully in server.ts

