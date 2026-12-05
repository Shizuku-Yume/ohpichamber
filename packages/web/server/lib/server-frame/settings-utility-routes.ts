import type { Application } from '../shared/http-contracts.js';
import { operationFailedProblem, reasonProblem } from '../shared/http-problem.js';
import { parseJsonObject } from '../shared/json-values.js';
import { registerThemeCatalogRoutes } from '../appearance/theme-catalog.js';
import { ThemeImportStorageError } from '../appearance/theme-runtime.js';
import type { NormalizedTheme } from '../appearance/theme-runtime.js';
import type { Request } from '../shared/http-contracts.js';

export interface SettingsUtilityRouteDependencies {
  readCustomThemesFromDisk: () => Promise<NormalizedTheme[]>;
  saveImportedTheme: (raw: Request['body']) => Promise<NormalizedTheme>;
  deleteImportedTheme: (id: string | undefined) => Promise<void>;
}

export const registerSettingsUtilityRoutes = (app: Application, dependencies: SettingsUtilityRouteDependencies) => {
  const {
    readCustomThemesFromDisk,
    saveImportedTheme,
    deleteImportedTheme,
  } = dependencies;

  app.get('/api/config/themes', async (_req, res) => {
    try {
      const customThemes = await readCustomThemesFromDisk();
      res.json({ themes: customThemes });
    } catch (error) {
      console.error('Failed to load custom themes:', error);
      operationFailedProblem(res, 'Failed to load custom themes');
    }
  });

  app.post('/api/config/themes', async (req, res) => {
    try {
      const theme = await saveImportedTheme((parseJsonObject(req.body) ?? {}).theme);
      res.status(201).json({ theme });
    } catch (error) {
      if (error instanceof ThemeImportStorageError) {
        const detail = error.status === 409
          ? 'An imported theme with this identity already exists'
          : error.status === 413
            ? 'The theme exceeds the size limit'
            : 'The imported theme is invalid';
        reasonProblem(res, error.status, detail, error.code);
        return;
      }
      console.error('[themes] Failed to save imported theme:', error);
      operationFailedProblem(res, 'The theme could not be saved');
    }
  });

  registerThemeCatalogRoutes(app);
  app.delete('/api/config/themes/:id', async (req, res) => {
    try {
      await deleteImportedTheme(req.params.id);
      res.json({ success: true });
    } catch (error) {
      if (error instanceof ThemeImportStorageError) {
        reasonProblem(res, error.status, 'The theme could not be deleted', error.code);
        return;
      }
      console.error('[themes] Failed to delete imported theme:', error);
      operationFailedProblem(res, 'The theme could not be deleted');
    }
  });
};
