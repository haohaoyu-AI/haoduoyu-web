// 只在服务器识别录音时初始化容器读写器。
import {
  Input,BufferSource,WEBM,MP4,OGG,MP3,WAVE,
  EncodedPacketSink,Output,BufferTarget,EncodedAudioPacketSource,
  WebMOutputFormat,Mp4OutputFormat,Mp3OutputFormat,WavOutputFormat,
} from 'mediabunny';

const MAX_WINDOW_SECONDS=48;

function mediaInput(bytes) {
  return new Input({source:new BufferSource(bytes),formats:[WEBM,MP4,OGG,MP3,WAVE]});
}
export async function longerThanSync(bytes) {
  const input=mediaInput(bytes);
  try {return await (await input.getPrimaryAudioTrack())?.computeDuration()>55;}
  catch {return false;} // 旧客户端的时长可能只是估计，交给识别端验证封装。
  finally {input.dispose();}
}
export async function* recognitionWindows(bytes,maxBytes) {
  const input=mediaInput(bytes);
  try {
    const track=await input.getPrimaryAudioTrack();
    const codec=await track?.getCodec();
    const decoderConfig=await track?.getDecoderConfig();
    if(!decoderConfig)throw Error('missing audio');
    const Format=codec==='opus'||codec==='vorbis'?WebMOutputFormat:codec==='aac'?Mp4OutputFormat:codec==='mp3'?Mp3OutputFormat:WavOutputFormat;
    let output,source,start=0,size=0;
    for await(const packet of new EncodedPacketSink(track).packets()) {
      if(output&&(packet.timestamp-start>=MAX_WINDOW_SECONDS||size+packet.data.length>maxBytes)) {
        await output.finalize();
        yield {bytes:Buffer.from(output.target.buffer),startMs:Math.max(0,Math.round(start*1000))};
        output=null;
      }
      if(!output) {
        start=packet.timestamp;
        size=0;
        output=new Output({format:new Format(),target:new BufferTarget()});
        source=new EncodedAudioPacketSource(codec);
        output.addAudioTrack(source);
        await output.start();
      }
      await source.add(packet.clone({timestamp:packet.timestamp-start}),size===0?{decoderConfig}:undefined);
      size+=packet.data.length;
    }
    if(!output)throw Error('missing packets');
    await output.finalize();
    yield {bytes:Buffer.from(output.target.buffer),startMs:Math.max(0,Math.round(start*1000))};
  } finally {input.dispose();}
}
