#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#include <vector>
#include <cmath>
#include "transcribe.h"
#include "transcribe/vad.h"
#define DR_WAV_IMPLEMENTATION
#include "dr_wav.h"
#include <climits>

static void quiet(transcribe_log_level, const char *, void *) {}
static void emit(NSDictionary *object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
    if (!data) return;
    fwrite(data.bytes, 1, data.length, stdout); fputc('\n', stdout); fflush(stdout);
}
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2 && argc != 3) return 2;
        transcribe_log_set(quiet, nullptr);
        struct transcribe_session *session = nullptr;
        if (transcribe_open(argv[1], nullptr, nullptr, &session) != TRANSCRIBE_OK) {
            emit(@{ @"event": @"error", @"code": @"MODEL_LOAD_FAILED" }); return 1;
        }
        struct transcribe_model *vadModel = nullptr;
        struct transcribe_vad_session *vad = nullptr;
        if (argc == 3 && (transcribe_model_load_file(argv[2], nullptr, &vadModel) != TRANSCRIBE_OK ||
                          transcribe_vad_session_init(vadModel, nullptr, &vad) != TRANSCRIBE_OK)) {
            if (vadModel) transcribe_model_free(vadModel);
            transcribe_close(session); emit(@{ @"event": @"error", @"code": @"VAD_LOAD_FAILED" }); return 1;
        }
        const char *backend = transcribe_model_backend(transcribe_get_model(session));
        emit(@{ @"event": @"ready", @"backend": backend ? [NSString stringWithUTF8String:backend] : @"unknown", @"vad": @(vad != nullptr) });
        char line[16386];
        while (fgets(line, sizeof(line), stdin)) {
            @autoreleasepool {
                size_t length = strlen(line);
                if (!length || line[length - 1] != '\n') { emit(@{ @"event": @"error", @"code": @"INVALID_REQUEST" }); break; }
                NSData *data = [NSData dataWithBytes:line length:length];
                id req = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if (![req isKindOfClass:[NSDictionary class]]) { emit(@{ @"event": @"error", @"code": @"INVALID_REQUEST" }); continue; }
                id ident = req[@"id"], path = req[@"audioPath"];
                if (![ident isKindOfClass:[NSString class]] || [ident length] == 0 || [ident length] > 128 || ![path isKindOfClass:[NSString class]] || [path length] == 0 || [path length] > 4096 || ![path isAbsolutePath] || [path rangeOfString:[NSString stringWithFormat:@"%C", (unichar)0]].location != NSNotFound) {
                    emit(@{ @"event": @"error", @"code": @"INVALID_REQUEST" }); continue;
                }
                NSDictionary *attributes = [[NSFileManager defaultManager] attributesOfItemAtPath:path error:nil];
                if (!attributes || [attributes fileSize] > 64ULL * 1024 * 1024) {
                    emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue;
                }
                id requested = req[@"language"] ?: @"en";
                if (![requested isKindOfClass:[NSString class]] || [requested length] == 0 || [requested length] > 32) {
                    emit(@{ @"id": ident, @"error": @"INVALID_LANGUAGE" }); continue;
                }
                NSRegularExpression *langPattern = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$" options:0 error:nil];
                if ([langPattern numberOfMatchesInString:requested options:0 range:NSMakeRange(0, [requested length])] != 1) {
                    emit(@{ @"id": ident, @"error": @"INVALID_LANGUAGE" }); continue;
                }
                struct transcribe_capabilities caps; transcribe_capabilities_init(&caps);
                if (transcribe_model_get_capabilities(transcribe_get_model(session), &caps) != TRANSCRIBE_OK) {
                    emit(@{ @"id": ident, @"error": @"UNSUPPORTED_LANGUAGE" }); continue;
                }
                NSString *primary = [[[requested componentsSeparatedByString:@"-"] firstObject] lowercaseString];
                NSString *selected = nil;
                for (int i = 0; i < caps.n_languages; ++i) {
                    NSString *lang = [NSString stringWithUTF8String:caps.languages[i]];
                    NSString *modelPrimary = [[[lang componentsSeparatedByString:@"-"] firstObject] lowercaseString];
                    if ([primary isEqualToString:modelPrimary]) {
                        if (!selected || [lang caseInsensitiveCompare:requested] == NSOrderedSame ||
                            [lang caseInsensitiveCompare:primary] == NSOrderedSame) selected = lang;
                        if ([lang caseInsensitiveCompare:requested] == NSOrderedSame) break;
                    }
                }
                if (!selected) { emit(@{ @"id": ident, @"error": @"UNSUPPORTED_LANGUAGE" }); continue; }
                drwav wav;
                if (!drwav_init_file(&wav, [path fileSystemRepresentation], nullptr)) {
                    emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue;
                }
                drwav_uint64 frames = wav.totalPCMFrameCount;
                unsigned channels = wav.channels, rate = wav.sampleRate;
                if (channels < 1 || channels > 8 || rate < 8000 || rate > 192000 || frames == 0 || frames > (drwav_uint64)rate * 600 || frames * channels > 64ULL * 1024 * 1024 / sizeof(float)) {
                    drwav_uninit(&wav); emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue;
                }
                std::vector<float> interleaved((size_t)frames * channels);
                drwav_uint64 read = drwav_read_pcm_frames_f32(&wav, frames, interleaved.data());
                drwav_uninit(&wav);
                if (read != frames) { emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue; }
                AVAudioFormat *inputFormat = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:rate channels:1];
                AVAudioFormat *outputFormat = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:16000 channels:1];
                AVAudioPCMBuffer *input = [[AVAudioPCMBuffer alloc] initWithPCMFormat:inputFormat frameCapacity:(AVAudioFrameCount)frames];
                if (!inputFormat || !outputFormat || !input || !input.floatChannelData) { emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue; }
                input.frameLength = (AVAudioFrameCount)frames;
                bool valid = true;
                for (size_t i = 0; i < frames; ++i) {
                    float mono = 0; for (unsigned c = 0; c < channels; ++c) { float sample = interleaved[i * channels + c]; if (!std::isfinite(sample)) valid = false; mono += sample; }
                    input.floatChannelData[0][i] = mono / channels;
                }
                if (!valid) { emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue; }
                AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:inputFormat toFormat:outputFormat];
                AVAudioFrameCount capacity = (AVAudioFrameCount)ceil((double)frames * 16000 / rate) + 256;
                AVAudioPCMBuffer *output = [[AVAudioPCMBuffer alloc] initWithPCMFormat:outputFormat frameCapacity:capacity];
                if (!converter || !output || !output.floatChannelData) { emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue; }
                __block BOOL sent = NO;
                NSError *conversionError = nil;
                AVAudioConverterOutputStatus converted = [converter convertToBuffer:output error:&conversionError withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount, AVAudioConverterInputStatus *status) {
                    if (sent) { *status = AVAudioConverterInputStatus_EndOfStream; return nil; }
                    sent = YES; *status = AVAudioConverterInputStatus_HaveData; return input;
                }];
                if (converted == AVAudioConverterOutputStatus_Error || output.frameLength == 0) {
                    emit(@{ @"id": ident, @"error": @"INVALID_AUDIO" }); continue;
                }
                if (vad) {
                    struct transcribe_vad_params vp; transcribe_vad_params_init(&vp); vp.min_speech_ms = 100;
                    struct transcribe_vad_result vr; transcribe_vad_result_init(&vr);
                    if (transcribe_vad_run(vad, output.floatChannelData[0], (int)output.frameLength, &vp) != TRANSCRIBE_OK ||
                        transcribe_vad_get_result(vad, &vr) != TRANSCRIBE_OK) {
                        emit(@{ @"id": ident, @"error": @"VAD_FAILED" }); continue;
                    }
                    if (vr.n_segments == 0) { emit(@{ @"id": ident, @"text": @"" }); continue; }
                }
                struct transcribe_run_params params; transcribe_run_params_init(&params);
                params.language = [selected UTF8String];
                transcribe_status st = transcribe_run(session, output.floatChannelData[0], (int)output.frameLength, &params);
                if (st != TRANSCRIBE_OK) { emit(@{ @"id": ident, @"error": @"TRANSCRIPTION_FAILED" }); continue; }
                const char *text = transcribe_full_text(session);
                NSString *result = text ? [NSString stringWithUTF8String:text] : @"";
                if (!result) { emit(@{ @"id": ident, @"error": @"TRANSCRIPTION_FAILED" }); continue; }
                emit(@{ @"id": ident, @"text": result });
            }
        }
        if (vad) transcribe_vad_session_free(vad);
        if (vadModel) transcribe_model_free(vadModel);
        transcribe_close(session);
    }
    return 0;
}
