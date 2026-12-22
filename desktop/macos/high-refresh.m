#import "high-refresh.h"

// Private WebKit SPI. Only compiled for explicitly opted-in local previews.
@interface WKPreferences (KeptPreview)
+ (NSArray *)_features;
- (void)_setEnabled:(BOOL)enabled forFeature:(id)feature;
@end

void keptConfigureRefresh(WKWebView *view) {
    if ([NSProcessInfo.processInfo.environment[@"KEPT_HIGH_REFRESH"] isEqualToString:@"0"]) return;
    BOOL fastDisplay = NO;
    for (NSScreen *screen in NSScreen.screens) {
        if (screen.maximumFramesPerSecond > 60) fastDisplay = YES;
    }
    if (!fastDisplay) return;

    WKPreferences *preferences = view.configuration.preferences;
    if (![WKPreferences respondsToSelector:@selector(_features)] ||
        ![preferences respondsToSelector:@selector(_setEnabled:forFeature:)]) return;
    @try {
        for (id feature in [WKPreferences _features]) {
            if ([feature respondsToSelector:@selector(key)] &&
                [[feature valueForKey:@"key"] isEqualToString:@"PreferPageRenderingUpdatesNear60FPSEnabled"]) {
                [preferences _setEnabled:NO forFeature:feature];
                return;
            }
        }
    } @catch (NSException *exception) {
        NSLog(@"Kept using default WebKit refresh rate (%@)", exception.name);
    }
}
