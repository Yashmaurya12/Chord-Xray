"""
Runs Demucs separation while shimming torchaudio.save to soundfile.write
so torchaudio >= 2.11 does not require external torchcodec shared FFmpeg DLLs.
"""
import sys
import soundfile as sf
import torchaudio
from demucs.separate import main as demucs_main


def _soundfile_save(uri, src, sample_rate, **kwargs):
    data = src.detach().cpu().numpy()
    if data.ndim == 2:
        data = data.T
    sf.write(str(uri), data, int(sample_rate))


torchaudio.save = _soundfile_save

if __name__ == "__main__":
    demucs_main(sys.argv[1:])
