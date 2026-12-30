#import <AppKit/AppKit.h>
#import <MediaPlayer/MediaPlayer.h>
#include <node_api.h>

// The main process owns one Now Playing session. MediaPlayer may invoke a
// command on another thread, so only the Node callback enters JavaScript.
static napi_threadsafe_function commands;
static NSArray *targets;
static NSNumber *owner;
static MPMediaItemArtwork *artwork;

static void deliver(napi_env env, napi_value callback, void *context, void *data) {
    NSArray *message = CFBridgingRelease(data);
    if (!env || !callback) return;
    napi_value receiver, args[3];
    napi_get_undefined(env, &receiver);
    napi_create_double(env, [message[0] doubleValue], &args[0]);
    napi_create_string_utf8(env, [message[1] UTF8String], NAPI_AUTO_LENGTH, &args[1]);
    napi_create_double(env, [message[2] doubleValue], &args[2]);
    napi_call_function(env, receiver, callback, 3, args, NULL);
}

static void bindCommand(NSMutableArray *bindings, MPRemoteCommand *command, NSString *name) {
    id target = [command addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        double seconds = [event isKindOfClass:MPChangePlaybackPositionCommandEvent.class]
            ? ((MPChangePlaybackPositionCommandEvent *)event).positionTime : 0;
        @synchronized (MPRemoteCommandCenter.class) {
            if (!commands || !owner) return MPRemoteCommandHandlerStatusNoSuchContent;
            void *data = (__bridge_retained void *)@[owner, name, @(seconds)];
            if (napi_call_threadsafe_function(commands, data, napi_tsfn_nonblocking) == napi_ok)
                return MPRemoteCommandHandlerStatusSuccess;
            CFRelease(data);
            return MPRemoteCommandHandlerStatusCommandFailed;
        }
    }];
    [bindings addObject:@[command, target]];
}

static void stop(void) {
    if (!targets) return;
    @synchronized (MPRemoteCommandCenter.class) { owner = nil; }
    for (NSArray *pair in targets) [(MPRemoteCommand *)pair[0] removeTarget:pair[1]];
    targets = nil;
    artwork = nil;
    MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
    center.playbackState = MPNowPlayingPlaybackStateStopped;
    center.nowPlayingInfo = nil;
}

static void cleanup(void *context) {
    stop();
    @synchronized (MPRemoteCommandCenter.class) {
        if (commands) napi_release_threadsafe_function(commands, napi_tsfn_abort);
        commands = NULL;
    }
}

static napi_value publish(napi_env env, napi_callback_info info) {
    size_t count = 2, length = 0;
    napi_value args[2], result;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    napi_get_undefined(env, &result);
    if (!count) { stop(); return result; }
    if (!commands && count == 2) {
        napi_value label;
        napi_create_string_utf8(env, "Kept Now Playing", NAPI_AUTO_LENGTH, &label);
        if (napi_create_threadsafe_function(env, args[1], NULL, label, 32, 1, NULL, NULL,
                                            NULL, deliver, &commands) != napi_ok) return result;
        napi_unref_threadsafe_function(env, commands);
        napi_add_env_cleanup_hook(env, cleanup, NULL);
    }
    if (!commands || napi_get_value_string_utf8(env, args[0], NULL, 0, &length) != napi_ok) return result;
    NSMutableData *data = [NSMutableData dataWithLength:length + 1];
    napi_get_value_string_utf8(env, args[0], data.mutableBytes, length + 1, &length);
    data.length = length;
    NSDictionary *track = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (!track) return result;
    if (![owner isEqual:track[@"owner"]]) artwork = nil;
    @synchronized (MPRemoteCommandCenter.class) { owner = track[@"owner"]; }
    MPRemoteCommandCenter *remote = MPRemoteCommandCenter.sharedCommandCenter;
    if (!targets) {
        NSMutableArray *bindings = [NSMutableArray array];
        bindCommand(bindings, remote.playCommand, @"play");
        bindCommand(bindings, remote.pauseCommand, @"pause");
        bindCommand(bindings, remote.togglePlayPauseCommand, @"toggle");
        bindCommand(bindings, remote.nextTrackCommand, @"next");
        bindCommand(bindings, remote.previousTrackCommand, @"previous");
        bindCommand(bindings, remote.changePlaybackPositionCommand, @"seek");
        targets = bindings;
    }
    for (NSArray *pair in targets) [(MPRemoteCommand *)pair[0] setEnabled:YES];
    remote.changePlaybackPositionCommand.enabled = [track[@"seekable"] boolValue];
    BOOL playing = [track[@"playing"] boolValue];
    NSMutableDictionary *metadata = [@{
        MPMediaItemPropertyTitle: track[@"title"],
        MPMediaItemPropertyArtist: track[@"artist"],
        MPMediaItemPropertyAlbumTitle: track[@"album"],
        MPMediaItemPropertyPlaybackDuration: track[@"duration"],
        MPNowPlayingInfoPropertyElapsedPlaybackTime: track[@"position"],
        MPNowPlayingInfoPropertyPlaybackRate: @(playing ? 1 : 0),
        MPNowPlayingInfoPropertyDefaultPlaybackRate: @1,
        MPNowPlayingInfoPropertyMediaType: @(MPNowPlayingInfoMediaTypeAudio)
    } mutableCopy];
    if (track[@"artwork"]) {
        NSData *bytes = [[NSData alloc] initWithBase64EncodedString:track[@"artwork"] options:0];
        NSImage *image = bytes ? [[NSImage alloc] initWithData:bytes] : nil;
        if (image.isValid) artwork = [[MPMediaItemArtwork alloc] initWithBoundsSize:image.size
            requestHandler:^NSImage *(CGSize size) { return image; }];
    }
    if (artwork) metadata[MPMediaItemPropertyArtwork] = artwork;
    MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
    center.nowPlayingInfo = metadata;
    center.playbackState = playing ? MPNowPlayingPlaybackStatePlaying : MPNowPlayingPlaybackStatePaused;
    return result;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "publish", NAPI_AUTO_LENGTH, publish, NULL, &fn);
    napi_set_named_property(env, exports, "publish", fn);
    return exports;
}
