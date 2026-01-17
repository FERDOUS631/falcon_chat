
export interface Message {
  role: 'user' | 'falcon';
  text: string;
  timestamp: number;
  type?: 'text' | 'image' | 'system';
}

export interface Task {
  id: string;
  content: string;
  completed: boolean;
}

export interface VoiceState {
  isListening: boolean;
  isThinking: boolean;
  isSpeaking: boolean;
  isSleeping: boolean;
}
