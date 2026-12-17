/**
 * Dependencies (feature 11; behaviour-dependencies-map.md APM-DEPMAP-01..05): the inventory, one
 * dependency (overview, operations) and one operation. The selected dependency and operation are
 * URL keys (`dep`, `op`); the tab is the route under `apm/dependencies/`.
 */
import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { DependencyDetail } from './DependencyDetail';
import { DependencyInventory } from './DependencyInventory';
import { inventoryLink } from './dependencyLinks';
import { OperationDetail } from './OperationDetail';

export function DependenciesPage() {
  const location = useLocation();
  const { search } = useApm();
  const name = search.get(APM_URL.dependency);
  const spanName = search.get(APM_URL.spanName);
  const toInventory = <Navigate to={inventoryLink(location.search)} replace />;
  return (
    <Routes>
      <Route index element={<DependencyInventory />} />
      <Route path="overview" element={name ? <DependencyDetail tab="overview" name={name} /> : toInventory} />
      <Route path="operations" element={name ? <DependencyDetail tab="operations" name={name} /> : toInventory} />
      <Route path="operation" element={name && spanName ? <OperationDetail name={name} spanName={spanName} /> : toInventory} />
      <Route path="*" element={toInventory} />
    </Routes>
  );
}
