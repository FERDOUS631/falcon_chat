
import React, { useState, useEffect, useRef, useCallback } from 'react';
// Import Modality and LiveServerMessage from @google/genai
import { GoogleGenAI, GenerateContentResponse, Type, Modality, LiveServerMessage } from "@google/genai";
import { Message, Task, VoiceState } from './types';
import { FALCON_SYSTEM_INSTRUCTION, MOTIVATIONAL_QUOTES } from './constants';
import { 
  decodeBase64, 
  decodeAudioData, 
  createBlobFromFloat32 
} from './services/audioService';

const App: React.FC = () => {
  // State
  const [messages, setMessages] = useState<Message[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [input, setInput] = useState('');
  const [voiceState, setVoiceState] = useState<VoiceState>({
    isListening: false,
    isThinking: false,
    isSpeaking: false,
    isSleeping: false,
  });
  const [currentTime, setCurrentTime] = useState(new Date());

  // Refs for Audio/Gemini
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const outAudioContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const transcriptionRef = useRef('');

  // Initialize
  useEffect(() => {
    // Load tasks from localStorage
    const savedTasks = localStorage.getItem('falcon_tasks');
    if (savedTasks) setTasks(JSON.parse(savedTasks));

    // Update Clock
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);

    // Initial Greeting
    const hour = new Date().getHours();
    let greet = "Good night!";
    if (hour >= 5 && hour < 12) greet = "Good morning!";
    else if (hour >= 12 && hour < 17) greet = "Good afternoon!";
    else if (hour >= 17 && hour < 22) greet = "Good evening!";

    setMessages([{ 
      role: 'falcon', 
      text: `${greet} I am Falcon July-36, your personal AI assistant. How can I help you today, Sir?`, 
      timestamp: Date.now() 
    }]);

    return () => {
      clearInterval(timer);
      if (sessionRef.current) sessionRef.current.close();
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('falcon_tasks', JSON.stringify(tasks));
  }, [tasks]);

  // Audio Setup
  const initAudio = useCallback(async () => {
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext({ sampleRate: 16000 });
      outAudioContextRef.current = new AudioContext({ sampleRate: 24000 });
    }
  }, []);

  // Use LiveServerMessage for better type safety
  const handleLiveMessage = useCallback(async (message: LiveServerMessage) => {
    // Transcription
    if (message.serverContent?.outputTranscription) {
      transcriptionRef.current += message.serverContent.outputTranscription.text;
    }

    if (message.serverContent?.turnComplete) {
      const fullText = transcriptionRef.current;
      if (fullText) {
        setMessages(prev => [...prev, { role: 'falcon', text: fullText, timestamp: Date.now() }]);
        transcriptionRef.current = '';
      }
      setVoiceState(v => ({ ...v, isThinking: false }));
    }

    // Audio Output
    const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
    if (base64Audio && outAudioContextRef.current) {
      const ctx = outAudioContextRef.current;
      nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
      
      const audioBuffer = await decodeAudioData(
        decodeBase64(base64Audio),
        ctx,
        24000,
        1
      );
      
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
      source.onended = () => {
        sourcesRef.current.delete(source);
        if (sourcesRef.current.size === 0) setVoiceState(v => ({ ...v, isSpeaking: false }));
      };
      
      source.start(nextStartTimeRef.current);
      nextStartTimeRef.current += audioBuffer.duration;
      sourcesRef.current.add(source);
      setVoiceState(v => ({ ...v, isSpeaking: true }));
    }

    // Interrupt
    if (message.serverContent?.interrupted) {
      sourcesRef.current.forEach(s => s.stop());
      sourcesRef.current.clear();
      nextStartTimeRef.current = 0;
      setVoiceState(v => ({ ...v, isSpeaking: false }));
    }
  }, []);

  const startListening = async () => {
    try {
      await initAudio();
      setVoiceState(v => ({ ...v, isListening: true, isSleeping: false }));
      
      // Use process.env.API_KEY directly as per guidelines
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      
      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          systemInstruction: FALCON_SYSTEM_INSTRUCTION,
          // Fixed: Use Modality.AUDIO instead of 'AUDIO' string
          responseModalities: [Modality.AUDIO],
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } }
          }
        },
        callbacks: {
          onopen: () => {
            const source = audioContextRef.current!.createMediaStreamSource(stream);
            const processor = audioContextRef.current!.createScriptProcessor(4096, 1, 1);
            
            processor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const blob = createBlobFromFloat32(inputData);
              // Send input only after session resolves
              sessionPromise.then(session => session.sendRealtimeInput({ media: blob }));
            };
            
            source.connect(processor);
            processor.connect(audioContextRef.current!.destination);
          },
          onmessage: handleLiveMessage,
          onerror: (e) => console.error("Session Error:", e),
          onclose: () => setVoiceState(v => ({ ...v, isListening: false }))
        }
      });
      
      sessionRef.current = await sessionPromise;
    } catch (err) {
      console.error("Failed to start listening:", err);
      setVoiceState(v => ({ ...v, isListening: false }));
    }
  };

  const stopListening = () => {
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    setVoiceState(v => ({ ...v, isListening: false }));
  };

  // Text Command Processing
  const handleSendCommand = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!input.trim()) return;

    const userText = input;
    setInput('');
    setMessages(prev => [...prev, { role: 'user', text: userText, timestamp: Date.now() }]);
    setVoiceState(v => ({ ...v, isThinking: true }));

    // Local Logic shortcuts (from Python inspiration)
    if (userText.toLowerCase().includes('time')) {
       const resp = `Sir, the time is ${new Date().toLocaleTimeString()}.`;
       speakText(resp);
       return;
    }

    if (userText.toLowerCase().includes('quote') || userText.toLowerCase().includes('motivate')) {
       const quote = MOTIVATIONAL_QUOTES[Math.floor(Math.random() * MOTIVATIONAL_QUOTES.length)];
       speakText(quote);
       return;
    }

    // Call Gemini for complex logic
    try {
      // Use process.env.API_KEY directly
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      const response = await ai.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: userText,
        config: {
          systemInstruction: FALCON_SYSTEM_INSTRUCTION,
        }
      });
      
      const falconResponse = response.text || "I'm sorry, I couldn't process that.";
      speakText(falconResponse);
    } catch (error) {
      speakText("There was a connection error, Sir. Please check my systems.");
    } finally {
      setVoiceState(v => ({ ...v, isThinking: false }));
    }
  };

  const speakText = async (text: string) => {
    setMessages(prev => [...prev, { role: 'falcon', text, timestamp: Date.now() }]);
    
    // Attempt high quality TTS
    try {
      // Use process.env.API_KEY directly
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      const resp = await ai.models.generateContent({
        model: 'gemini-2.5-flash-preview-tts',
        contents: [{ parts: [{ text }] }],
        config: {
          // Fixed: Use Modality.AUDIO instead of 'AUDIO' string
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoide' } }
          }
        }
      });

      const base64Audio = resp.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (base64Audio) {
        if (!outAudioContextRef.current) outAudioContextRef.current = new AudioContext({ sampleRate: 24000 });
        const ctx = outAudioContextRef.current;
        const audioBuffer = await decodeAudioData(decodeBase64(base64Audio), ctx, 24000, 1);
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(ctx.destination);
        source.start();
        setVoiceState(v => ({ ...v, isSpeaking: true }));
        source.onended = () => setVoiceState(v => ({ ...v, isSpeaking: false }));
      }
    } catch (e) {
      // Fallback to Web Speech API if Gemini TTS fails
      const utterance = new SpeechSynthesisUtterance(text);
      window.speechSynthesis.speak(utterance);
    }
  };

  const addTask = (content: string) => {
    setTasks(prev => [...prev, { id: Date.now().toString(), content, completed: false }]);
  };

  const toggleTask = (id: string) => {
    setTasks(prev => prev.map(t => t.id === id ? { ...t, completed: !t.completed } : t));
  };

  const removeTask = (id: string) => {
    setTasks(prev => prev.filter(t => t.id !== id));
  };

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-[#050505]">
      {/* Top Header Bar */}
      <header className="flex justify-between items-center p-4 glass-panel border-b border-white/10 z-20">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-blue-600 flex items-center justify-center shadow-[0_0_15px_rgba(37,99,235,0.4)]">
            <i className="fas fa-robot text-white text-xl"></i>
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-wider text-blue-400">FALCON JULY-36</h1>
            <p className="text-[10px] text-gray-500 uppercase tracking-[0.2em]">Personal AI Intelligence</p>
          </div>
        </div>
        <div className="text-right">
          <p className="text-xl font-mono text-white/90">{currentTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
          <p className="text-xs text-gray-400 uppercase tracking-widest">{currentTime.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</p>
        </div>
      </header>

      {/* Main Experience Area */}
      <main className="flex-1 flex flex-col md:flex-row p-6 gap-6 relative overflow-hidden">
        {/* Left Side: Visualizer & Status */}
        <div className="flex-1 flex flex-col items-center justify-center relative">
          <div className={`relative w-64 h-64 md:w-80 md:h-80 flex items-center justify-center rounded-full falcon-core 
            ${voiceState.isListening ? 'ring-4 ring-blue-500/50' : 'ring-1 ring-white/10'} 
            ${voiceState.isThinking ? 'animate-pulse' : ''}
            ${voiceState.isSleeping ? 'opacity-30' : 'opacity-100'}`}>
            
            {/* Pulsing rings for status */}
            <div className={`absolute inset-0 rounded-full border border-blue-500/20 ${voiceState.isSpeaking ? 'animate-ping' : ''}`}></div>
            <div className={`absolute -inset-4 rounded-full border border-blue-500/10 ${voiceState.isSpeaking ? 'animate-ping' : ''}`} style={{animationDelay: '0.5s'}}></div>
            
            {/* Core Avatar */}
            <div className="w-48 h-48 md:w-60 md:h-60 rounded-full overflow-hidden bg-gradient-to-br from-gray-900 to-black flex items-center justify-center border border-white/5">
                <i className={`fas fa-microchip text-7xl md:text-8xl text-blue-500 transition-all duration-500 
                  ${voiceState.isThinking ? 'rotate-180 scale-110' : ''}
                  ${voiceState.isSpeaking ? 'scale-105' : 'scale-100'}`}></i>
            </div>
          </div>

          <div className="mt-12 text-center">
            <h2 className="text-2xl font-light text-white/80">
              {voiceState.isListening ? 'Listening...' : 
               voiceState.isThinking ? 'Processing Intelligence...' :
               voiceState.isSpeaking ? 'Responding...' :
               voiceState.isSleeping ? 'Sleep Mode Active' : 'Waiting for Command'}
            </h2>
            <p className="text-sm text-gray-500 mt-2 italic">
              {voiceState.isSleeping ? 'Say "Falcon Wake" to reactivate' : 'Try saying "What is the time?"'}
            </p>
          </div>
        </div>

        {/* Right Side: Sidebar Controls */}
        <div className="w-full md:w-96 flex flex-col gap-6 z-10 overflow-y-auto pr-1">
          {/* Recent Transcripts */}
          <section className="flex-1 glass-panel rounded-2xl p-4 border border-white/5 flex flex-col overflow-hidden">
            <h3 className="text-xs uppercase tracking-widest text-blue-400 mb-4 font-bold border-b border-white/5 pb-2">Interaction Stream</h3>
            <div className="flex-1 overflow-y-auto space-y-4 pr-2 scrollbar-hide">
              {messages.map((m, i) => (
                <div key={i} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                  <div className={`max-w-[85%] p-3 rounded-2xl text-sm ${
                    m.role === 'user' 
                    ? 'bg-blue-600/20 border border-blue-500/20 text-white rounded-tr-none' 
                    : 'bg-white/5 border border-white/10 text-gray-200 rounded-tl-none'
                  }`}>
                    {m.text}
                  </div>
                  <span className="text-[10px] text-gray-600 mt-1 uppercase tracking-tighter">
                    {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))}
              {voiceState.isThinking && (
                <div className="flex items-center gap-2 text-blue-500 text-xs italic">
                  <div className="w-1 h-1 bg-blue-500 rounded-full animate-bounce"></div>
                  <div className="w-1 h-1 bg-blue-500 rounded-full animate-bounce" style={{animationDelay: '0.2s'}}></div>
                  <div className="w-1 h-1 bg-blue-500 rounded-full animate-bounce" style={{animationDelay: '0.4s'}}></div>
                  Falcon is thinking...
                </div>
              )}
            </div>
          </section>

          {/* Tasks/Todo List */}
          <section className="glass-panel rounded-2xl p-4 border border-white/5 max-h-64 flex flex-col">
            <div className="flex justify-between items-center mb-4 border-b border-white/5 pb-2">
              <h3 className="text-xs uppercase tracking-widest text-blue-400 font-bold">Active Tasks</h3>
              <span className="text-xs text-gray-500">{tasks.filter(t => !t.completed).length} items</span>
            </div>
            <div className="flex-1 overflow-y-auto space-y-2 mb-3">
              {tasks.length === 0 && <p className="text-xs text-gray-600 italic text-center py-4">No pending operations.</p>}
              {tasks.map(task => (
                <div key={task.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white/5 group">
                  <div className="flex items-center gap-3 overflow-hidden">
                    <button 
                      onClick={() => toggleTask(task.id)}
                      className={`w-4 h-4 rounded-full border ${task.completed ? 'bg-blue-500 border-blue-500' : 'border-white/20'}`}
                    >
                      {task.completed && <i className="fas fa-check text-[10px] text-white"></i>}
                    </button>
                    <span className={`text-xs truncate ${task.completed ? 'line-through text-gray-600' : 'text-gray-300'}`}>{task.content}</span>
                  </div>
                  <button onClick={() => removeTask(task.id)} className="opacity-0 group-hover:opacity-100 transition-opacity">
                    <i className="fas fa-trash text-gray-600 hover:text-red-500 text-[10px]"></i>
                  </button>
                </div>
              ))}
            </div>
            <div className="relative">
              <input 
                type="text" 
                placeholder="Assign new task..."
                className="w-full bg-black/50 border border-white/10 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-blue-500/50"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const val = (e.target as HTMLInputElement).value;
                    if (val) {
                      addTask(val);
                      (e.target as HTMLInputElement).value = '';
                    }
                  }
                }}
              />
            </div>
          </section>
        </div>
      </main>

      {/* Bottom Interaction Controls */}
      <footer className="p-6 glass-panel border-t border-white/10 z-20">
        <div className="max-w-4xl mx-auto flex items-center gap-4">
          <button 
            onClick={voiceState.isListening ? stopListening : startListening}
            className={`w-14 h-14 rounded-full flex items-center justify-center transition-all duration-300 shadow-xl
              ${voiceState.isListening 
                ? 'bg-red-500 shadow-red-500/20 scale-110 animate-pulse' 
                : 'bg-blue-600 shadow-blue-600/20 hover:scale-105'
              }`}
          >
            <i className={`fas ${voiceState.isListening ? 'fa-stop' : 'fa-microphone'} text-xl text-white`}></i>
          </button>
          
          <form onSubmit={handleSendCommand} className="flex-1 relative">
            <input 
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Query intelligence matrix..."
              className="w-full bg-white/5 border border-white/10 rounded-full py-4 px-6 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition-all placeholder:text-gray-600"
            />
            <button 
              type="submit"
              className="absolute right-4 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-gray-500 hover:text-blue-400 transition-colors"
            >
              <i className="fas fa-paper-plane"></i>
            </button>
          </form>

          <button 
            onClick={() => setVoiceState(v => ({ ...v, isSleeping: !v.isSleeping }))}
            className={`w-12 h-12 rounded-full glass-panel flex items-center justify-center border border-white/10 transition-colors
              ${voiceState.isSleeping ? 'text-blue-400' : 'text-gray-600 hover:text-blue-300'}`}
            title="Toggle Sleep Mode"
          >
            <i className="fas fa-moon"></i>
          </button>
        </div>
      </footer>

      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-blue-900/10 rounded-full blur-[120px]"></div>
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-900/10 rounded-full blur-[120px]"></div>
        <div className="absolute inset-0 opacity-[0.03] bg-[url('https://www.transparenttextures.com/patterns/carbon-fibre.png')]"></div>
      </div>
    </div>
  );
};

export default App;
