/**
 * APM routes under `/a/<plugin-id>/apm/`. Every page renders inside ApmShell (shared chrome and
 * search context). Unknown paths go to the service inventory, keeping the query string.
 */
import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { ApmShell } from '../components/ApmShell';
import { APM_ROUTE } from '../constants';
import { DatabasesPage } from './DatabasesPage';
import { DependenciesPage } from './DependenciesPage';
import { ServiceGroupsPage } from './ServiceGroupsPage';
import { ServiceMapPage } from './ServiceMapPage';
import { ServicePage } from './ServicePage';
import { TracePage } from './TracePage';
import { TracesPage } from './TracesPage';
import { ServicesPage } from './ServicesPage';

export function ApmRoutes() {
  const location = useLocation();
  return (
    <ApmShell>
      <Routes>
        <Route path="services" element={<ServicesPage />} />
        <Route path="services/:service/*" element={<ServicePage />} />
        <Route path="traces" element={<TracesPage />} />
        <Route path="traces/:traceId" element={<TracePage />} />
        <Route path="dependencies/*" element={<DependenciesPage />} />
        <Route path="databases/*" element={<DatabasesPage />} />
        <Route path="service-groups" element={<ServiceGroupsPage />} />
        <Route path="service-map" element={<ServiceMapPage />} />
        <Route
          path="*"
          element={<Navigate to={{ pathname: prefixRoute(`${APM_ROUTE}/services`), search: location.search }} replace />}
        />
      </Routes>
    </ApmShell>
  );
}
