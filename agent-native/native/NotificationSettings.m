#import <UserNotifications/UserNotifications.h>

// Run on a Koffi worker in the signed app. Only native objects cross the
// completion queue. A late completion owns its block even after a timeout.
int desktopBannerStatus(void) {
    @autoreleasepool {
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        __block int status = -1;
        [[UNUserNotificationCenter currentNotificationCenter]
            getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                if (settings.authorizationStatus == UNAuthorizationStatusDenied) {
                    status = 0;
                } else if (settings.authorizationStatus == UNAuthorizationStatusAuthorized ||
                           settings.authorizationStatus == UNAuthorizationStatusProvisional) {
                    status = settings.alertSetting == UNNotificationSettingEnabled &&
                             settings.alertStyle != UNAlertStyleNone;
                }
                dispatch_semaphore_signal(ready);
            }];
        if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC))) {
            return -1;
        }
        return status;
    }
}
