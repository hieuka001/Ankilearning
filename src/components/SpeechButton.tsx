import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useSettings } from '../contexts/SettingsContext';
import { speakText } from '../lib/tts';

interface SpeechButtonProps {
  text: string;
  className?: string;
  size?: 'default' | 'sm' | 'lg' | 'icon';
  variant?: 'ghost' | 'outline' | 'default';
}

const SpeechButton: React.FC<SpeechButtonProps> = ({ text, className, size = 'icon', variant = 'ghost' }) => {
  const { settings } = useSettings();
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  const toggle = () => {
    if (state !== 'idle') {
      stopRef.current?.();
      stopRef.current = null;
      setState('idle');
      return;
    }
    stopRef.current = speakText(text, {
      cloudEnabled: settings.cloudVoice,
      voiceEn: settings.voiceEn,
      voiceVi: settings.voiceVi,
      rate: settings.speechRate,
      onStateChange: setState,
    });
  };

  return (
    <Button
      variant={variant}
      size={size}
      onClick={(e) => {
        e.stopPropagation();
        toggle();
      }}
      className={`${className} transition-all active:scale-90`}
      title={state === 'idle' ? 'Phát âm thanh' : 'Dừng'}
      aria-label={state === 'idle' ? 'Phát âm thanh' : 'Dừng đọc'}
    >
      {state === 'loading' ? (
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
      ) : state === 'playing' ? (
        <VolumeX className="w-4 h-4 text-primary animate-pulse" />
      ) : (
        <Volume2 className="w-4 h-4" />
      )}
    </Button>
  );
};

export default SpeechButton;
